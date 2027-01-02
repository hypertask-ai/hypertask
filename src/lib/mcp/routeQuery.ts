import { NextResponse } from 'next/server';
import { PROBLEM_CONTENT_TYPE, problemFields } from '@/lib/api/problemDetails';
import { buildFieldError, type McpAllowedValue } from '@/lib/mcp/fieldError';
import { findParamWithNulByte } from '@/lib/mcp/listParams';
import { unknownFilterKeyMessage } from '@/lib/mcp/listQuery';
import { parseInt32Id, parsePositiveInt32 } from '@/lib/mcp/parseInt32Id';
import { refuseUnknownFields } from '@/lib/mcp/registry/task-write-body';
import { rejectUnknownQueryParams } from '@/lib/mcp/registry/unknown-query-params';
import { findMcpRoute } from '@/lib/mcp/routeTable';

const ID_QUERY_KEYS = new Set(['project_id', 'projectId', 'board_id', 'boardId', 'task_id', 'unique_index', 'section_id', 'sectionId', 'comment_id', 'attachment_id']);
const STARTS_AS_NUMBER = /^[-+]?\d/;
const BOARD_TICKET_REFERENCE = /^\d+-\d+$/;

function isMalformedId(raw: string): boolean {
  const value = raw.trim();
  return STARTS_AS_NUMBER.test(value) && !BOARD_TICKET_REFERENCE.test(value) && parseInt32Id(value) === null;
}

const BINARY_CONTENT_TYPE = /^(?:multipart|image|audio|video|font)\/|^application\/(?:octet-stream|pdf|zip)/i;
const ROUTE_FILTER_KEYS: Readonly<Record<string, readonly string[]>> = { '/comments': ['updated_since'] };
const JSON_NUL_ESCAPE = '\\u0000';

export function refuseField(field: string, message: string, request: Request, allowed?: readonly McpAllowedValue[]): NextResponse {
  const body = { ...buildFieldError('invalid_field', field, message, allowed), ...problemFields(400, message, request) };
  return NextResponse.json(body, { status: 400, headers: { 'Content-Type': PROBLEM_CONTENT_TYPE } });
}

function refuseNul(path: string, fallback: string, request: Request): NextResponse {
  const field = path.replaceAll('\0', '') || fallback;
  return refuseField(field, `${field} must not contain a NUL character`, request);
}

function childPath(parent: string, key: string, inArray: boolean): string {
  if (inArray) return `${parent}[${key}]`;
  return parent ? `${parent}.${key}` : key;
}

function findNulPath(root: unknown): string | null {
  const queue: { path: string; value: unknown }[] = [{ path: '', value: root }];
  for (const { path, value } of queue) {
    if (typeof value === 'string' && value.includes('\0')) return path;
    if (typeof value !== 'object' || value === null) continue;
    for (const [key, child] of Object.entries(value)) {
      const next = childPath(path, key, Array.isArray(value));
      if (key.includes('\0')) return next;
      queue.push({ path: next, value: child });
    }
  }
  return null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    console.warn('[mcpRouteQuery] Body is not valid JSON', error instanceof Error ? error.name : 'unknown');
    return null;
  }
}

export function rejectNulQuery(request: Request): NextResponse | null {
  if (!URL.canParse(request.url)) return null;
  const param = findParamWithNulByte(new URL(request.url).searchParams);
  return param === null ? null : refuseNul(param, 'query', request);
}

export function mayCarryJsonBody(request: Request): boolean {
  return request instanceof Request && request.body !== null && !request.bodyUsed
    && !BINARY_CONTENT_TYPE.test(request.headers.get('Content-Type') ?? '');
}

function peekBody(request: Request): Promise<string> {
  return request.clone().text().catch((error: unknown) => {
    console.warn('[mcpRouteQuery] Could not read the body', error instanceof Error ? error.name : 'unknown');
    return '';
  });
}

export async function rejectUnknownRouteBody(request: Request): Promise<NextResponse | null> {
  if (!URL.canParse(request.url)) return null;
  const accepted = findMcpRoute(new URL(request.url).pathname)?.body?.[request.method];
  const text = accepted ? await peekBody(request) : '';
  return accepted && text ? refuseUnknownFields(parseJson(text), accepted) : null;
}

export async function rejectNulBody(request: Request): Promise<NextResponse | null> {
  const text = await peekBody(request);
  if (!text.includes(JSON_NUL_ESCAPE)) return null;
  const path = findNulPath(parseJson(text));
  return path === null ? null : refuseNul(path, 'body', request);
}

function rejectMalformedIds(searchParams: URLSearchParams, request: Request): NextResponse | null {
  for (const [key, value] of searchParams) {
    const raw = ID_QUERY_KEYS.has(key) ? value.split(',').find(isMalformedId) : undefined;
    if (raw === undefined) continue;
    const field = key.replace('Id', '_id');
    const parsed = parsePositiveInt32(raw, field);
    const message = parsed.ok ? `${field} must be a positive integer` : parsed.message;
    return refuseField(field, message, request);
  }
  return null;
}

function rejectUnsupportedFilters(pathname: string, searchParams: URLSearchParams, request: Request): NextResponse | null {
  const supported = ROUTE_FILTER_KEYS[pathname.replace(/^\/api\/(?:mcp|v1)(?=\/)|\/$/g, '')];
  if (!supported) return null;
  const filter = parseJson(searchParams.get('filter') || '{}');
  const jsonKeys = typeof filter === 'object' && filter !== null && !Array.isArray(filter) ? Object.keys(filter) : [];
  const dottedKeys = [...searchParams.keys()].filter((key) => key.startsWith('filter.')).map((key) => key.slice('filter.'.length));
  const unsupported = [...jsonKeys, ...dottedKeys].find((key) => !supported.includes(key));
  return unsupported === undefined ? null : refuseField('filter', unknownFilterKeyMessage(unsupported, supported), request);
}

export function rejectUnknownRouteQuery(request: Request): NextResponse | null {
  if (request.method !== 'GET' || !URL.canParse(request.url)) return null;
  const { pathname, searchParams } = new URL(request.url);
  const query = findMcpRoute(pathname)?.query;
  if (!query) return null;
  return rejectUnknownQueryParams(searchParams, query, request)
    ?? rejectMalformedIds(searchParams, request)
    ?? rejectUnsupportedFilters(pathname, searchParams, request);
}
