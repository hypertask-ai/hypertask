import { randomUUID } from 'node:crypto'
import { STATUS_CODES } from 'node:http'
import { NextResponse } from 'next/server'
import { attachRequestId } from './requestId'

export const PROBLEM_CONTENT_TYPE = 'application/problem+json'

type RequestLike = { url?: string; headers?: Headers }

function requestPath(request?: RequestLike): string | undefined {
  if (!request?.url || !URL.canParse(request.url)) return undefined
  return new URL(request.url).pathname
}

export function problemFields(status: number, detail: string, request?: RequestLike) {
  const instance = requestPath(request)
  return {
    type: 'about:blank',
    title: STATUS_CODES[status] ?? 'Error',
    status,
    detail,
    ...(instance ? { instance } : {}),
  }
}

export function methodNotAllowedProblem(request: Request, allow: string): NextResponse {
  const detail = `Method ${request.method} not allowed. Allowed: ${allow}`
  return attachRequestId(request, NextResponse.json(
    { success: false, code: 'method_not_allowed', ...problemFields(405, detail, request), error: detail },
    { status: 405, headers: { Allow: allow, 'Content-Type': PROBLEM_CONTENT_TYPE } },
  ))
}

const CODE_BY_STATUS: Record<number, string> = { 413: 'payload_too_large', 429: 'rate_limited', 500: 'internal_error' }

function defaultCode(status: number): string {
  return CODE_BY_STATUS[status] ?? (STATUS_CODES[status] ?? 'Error').toLowerCase().replace(/[^a-z]+/g, '_')
}

function firstText(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && value.trim() !== '')
}

export async function withProblemContentType<T>(result: T, request?: RequestLike): Promise<T | NextResponse> {
  if (!(result instanceof Response) || result.status < 400) return result
  if (!/^application\/(problem\+)?json/.test(result.headers.get('Content-Type') ?? '')) return result
  const body: unknown = await result.clone().json().catch((error: unknown) => console.warn('[API] error reply is not valid JSON', error))
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return result
  const legacy: Record<string, unknown> = { ...body }
  const fields = problemFields(result.status, '', request)
  const detail = firstText(legacy.detail, legacy.message, legacy.error) ?? fields.title
  const title = legacy.type === 'about:blank' ? fields.title : legacy.title ?? fields.title
  const headers = new Headers(
    Array.from(result.headers.entries()).filter(([name]) => name.toLowerCase() !== 'content-length'),
  )
  headers.set('Content-Type', PROBLEM_CONTENT_TYPE)
  return NextResponse.json(
    { success: false, code: defaultCode(result.status), ...fields, ...legacy, title, status: result.status, detail },
    { status: result.status, headers },
  )
}

function correlationIdFor(request?: RequestLike): string {
  const supplied = request?.headers?.get?.('X-Correlation-ID')
  return supplied && /^[\w.-]{1,64}$/.test(supplied) ? supplied : randomUUID().slice(0, 8)
}

export function internalServerProblem(error: unknown, request?: RequestLike, publicMessage = 'Internal server error') {
  const correlationId = correlationIdFor(request)
  console.error('[API] internal server error', { correlationId }, error)
  const detail = `${publicMessage}. Reference: ${correlationId}`
  return NextResponse.json(
    { success: false, error: publicMessage, message: detail, ...problemFields(500, detail, request), correlationId },
    { status: 500, headers: { 'Content-Type': PROBLEM_CONTENT_TYPE } },
  )
}
