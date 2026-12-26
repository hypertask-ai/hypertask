import { createHash } from 'node:crypto'
import { NextRequest } from 'next/server'
import { isFeatureEnabled } from '@/lib/flags'
import { HTPR_10657_MCP_ABUSE_LIMITS_FLAG } from '@/lib/flags/definitions/htpr-10657-mcp-abuse-limits'
import { checkMcpRateLimit } from '@/lib/mcp/auth'
import type { McpAuthContext } from '@/lib/mcp/auth/types'
import { withRateLimitHeaders } from '@/lib/mcp/rateLimitHeaders'
import { decideMcpRateLimit, MCP_RATE_LIMIT_WINDOW_SECONDS } from '@/lib/mcp/rateLimitDecision'
import { getRedis } from '@/lib/redis'

const DEFAULT_IP_LIMIT = 120
const MAX_LOCAL_KEYS = 1_000
const localCounts = new Map<string, number>()
let localWindowStart = 0
const countedRequests = new WeakMap<Request, Request>()

function countLocally(key: string, windowStart: number): number {
  if (localWindowStart !== windowStart) {
    localCounts.clear()
    localWindowStart = windowStart
  }
  const bucket = localCounts.has(key) || localCounts.size < MAX_LOCAL_KEYS ? key : 'overflow'
  const count = (localCounts.get(bucket) ?? 0) + 1
  localCounts.set(bucket, count)
  return count
}

async function countInRedis(key: string): Promise<number> {
  const redis = await getRedis()
  const count = await redis.incr(key)
  if (count === 1) await redis.expire(key, MCP_RATE_LIMIT_WINDOW_SECONDS)
  return count
}

async function ipRetryAfter(request: Request): Promise<string | null> {
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || request.headers.get('x-real-ip') || 'unknown'
  const now = Math.floor(Date.now() / 1000)
  const windowStart = now - (now % MCP_RATE_LIMIT_WINDOW_SECONDS)
  const key = `mcp:ratelimit:ip:${createHash('sha256').update(ip).digest('hex')}:${windowStart}`
  const count = await countInRedis(key).catch(() => countLocally(key, windowStart))
  const limit = Number(process.env.MCP_RATE_LIMIT_PER_MINUTE)
  const decision = decideMcpRateLimit(count, limit > 0 ? limit : DEFAULT_IP_LIMIT, windowStart, now)
  return decision.limited ? String(decision.retryAfterSeconds) : null
}

async function callerRetryAfter(request: Request, bearer: string, ctx: McpAuthContext): Promise<string | null> {
  if (typeof checkMcpRateLimit !== 'function') return null
  const caller = { userId: ctx.user.id, agentId: ctx.agentId ?? (bearer.startsWith('htk_') ? 'cli' : undefined) }
  const callerKey = `mcp-http.${Buffer.from(JSON.stringify(caller)).toString('base64url')}.transport`
  const keyed = new NextRequest(request.url, { headers: { Authorization: `Bearer ${callerKey}` } })
  countedRequests.set(request, keyed)
  const limited = await checkMcpRateLimit(keyed, async () => ctx)
  return limited ? limited.headers.get('Retry-After') ?? '60' : null
}

export async function mcpTransportRetryAfter(request: Request, bearer: string | null, ctx?: McpAuthContext): Promise<string | null> {
  try {
    if (await isFeatureEnabled(HTPR_10657_MCP_ABUSE_LIMITS_FLAG, ctx?.user.id ?? 0)) {
      return bearer && ctx ? await callerRetryAfter(request, bearer, ctx) : await ipRetryAfter(request)
    }
  } catch (error) {
    console.warn('[MCP Transport Rate Limit] check failed, failing open:', error)
  }
  return null
}

export function withMcpTransportRateLimitHeaders(request: Request, response: Response): Response {
  const counted = countedRequests.get(request)
  return counted ? withRateLimitHeaders(response, counted) : response
}
