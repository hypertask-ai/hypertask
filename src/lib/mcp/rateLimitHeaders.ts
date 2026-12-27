import { NextResponse } from 'next/server'
import { PROBLEM_CONTENT_TYPE, problemFields } from '@/lib/api/problemDetails'
import { REFUSAL_REASON } from '@/lib/api/refusalReason'
import type { McpRateLimitDecision } from '@/lib/mcp/rateLimitDecision'

export type McpRateLimitReply = (request: Request, decision: McpRateLimitDecision) => NextResponse | null

const RATE_LIMIT_MESSAGE = 'Rate limit exceeded. Please slow down and try again shortly.'
const reportedDecisions = new WeakMap<Request, McpRateLimitDecision>()

function rateLimitHeaders(decision: McpRateLimitDecision): Record<string, string> {
  return {
    'X-RateLimit-Limit': String(decision.limit),
    'X-RateLimit-Remaining': String(decision.remaining),
    'X-RateLimit-Reset': String(decision.resetAtSeconds),
  }
}

export const plainRateLimitReply: McpRateLimitReply = (_request, decision) => {
  if (!decision.limited) return null
  return NextResponse.json(
    { message: RATE_LIMIT_MESSAGE },
    { status: 429, headers: { 'Retry-After': String(decision.retryAfterSeconds) } },
  )
}

export const reportedRateLimitReply: McpRateLimitReply = (request, decision) => {
  reportedDecisions.set(request, decision)
  if (!decision.limited) return null
  return NextResponse.json(
    {
      success: false,
      error: RATE_LIMIT_MESSAGE,
      message: RATE_LIMIT_MESSAGE,
      code: REFUSAL_REASON.rateLimited,
      ...problemFields(429, RATE_LIMIT_MESSAGE, request),
    },
    {
      status: 429,
      headers: {
        'Content-Type': PROBLEM_CONTENT_TYPE,
        'Retry-After': String(decision.retryAfterSeconds),
        ...rateLimitHeaders(decision),
      },
    },
  )
}

export function withRateLimitHeaders<T>(result: T, ...requests: Request[]): T {
  if (!(result instanceof Response)) return result
  const decision = requests.map(request => reportedDecisions.get(request)).find(Boolean)
  if (!decision) return result
  try {
    for (const [name, value] of Object.entries(rateLimitHeaders(decision))) result.headers.set(name, value)
  } catch (error) {
    console.warn('[MCP Rate Limit] reply headers are read-only', error)
  }
  return result
}
