import { randomUUID } from 'node:crypto'
import { STATUS_CODES } from 'node:http'
import { NextResponse } from 'next/server'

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

export async function withProblemContentType<T>(result: T, request?: RequestLike): Promise<T | NextResponse> {
  if (!(result instanceof Response) || result.status < 400) return result
  if (!/^application\/(problem\+)?json/.test(result.headers.get('Content-Type') ?? '')) return result
  const body: unknown = await result.clone().json().catch((error: unknown) => console.warn('[API] error reply is not valid JSON', error))
  if (typeof body !== 'object' || body === null) return result
  if (!('type' in body) || body.type !== 'about:blank' || !('detail' in body) || typeof body.detail !== 'string') return result
  const detail = 'message' in body && typeof body.message === 'string' ? body.message : body.detail
  const headers = new Headers(result.headers)
  headers.set('Content-Type', PROBLEM_CONTENT_TYPE)
  return NextResponse.json(
    { ...body, ...problemFields(result.status, detail, request) },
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
