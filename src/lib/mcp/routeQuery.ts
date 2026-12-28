import { NextResponse } from 'next/server';
import { PROBLEM_CONTENT_TYPE, problemFields } from '@/lib/api/problemDetails';
import { buildFieldError } from '@/lib/mcp/fieldError';
import { parseInt32Id, parsePositiveInt32 } from '@/lib/mcp/parseInt32Id';
import { rejectUnknownQueryParams } from '@/lib/mcp/registry/unknown-query-params';
import { findMcpRoute } from '@/lib/mcp/routeTable';

const ID_QUERY_KEYS = new Set(['project_id', 'projectId', 'board_id', 'boardId', 'task_id', 'unique_index', 'section_id', 'sectionId', 'comment_id', 'attachment_id']);
const STARTS_AS_NUMBER = /^[-+]?\d/;
const BOARD_TICKET_REFERENCE = /^\d+-\d+$/;

function isMalformedId(raw: string): boolean {
  const value = raw.trim();
  return STARTS_AS_NUMBER.test(value) && !BOARD_TICKET_REFERENCE.test(value) && parseInt32Id(value) === null;
}

function rejectMalformedIds(searchParams: URLSearchParams, request: Request): NextResponse | null {
  for (const [key, value] of searchParams) {
    const raw = ID_QUERY_KEYS.has(key) ? value.split(',').find(isMalformedId) : undefined;
    if (raw === undefined) continue;
    const field = key.replace('Id', '_id');
    const parsed = parsePositiveInt32(raw, field);
    const message = parsed.ok ? `${field} must be a positive integer` : parsed.message;
    const body = { ...buildFieldError('invalid_field', field, message), ...problemFields(400, message, request) };
    return NextResponse.json(body, { status: 400, headers: { 'Content-Type': PROBLEM_CONTENT_TYPE } });
  }
  return null;
}

export function rejectUnknownRouteQuery(request: Request): NextResponse | null {
  if (request.method !== 'GET' || !URL.canParse(request.url)) return null;
  const { pathname, searchParams } = new URL(request.url);
  const query = findMcpRoute(pathname)?.query;
  if (!query) return null;
  return rejectUnknownQueryParams(searchParams, query, request) ?? rejectMalformedIds(searchParams, request);
}
