import type { NextRequest, NextResponse } from 'next/server';
import {
  HTPR_10150_RELAXED_MCP_RATE_LIMITS_FLAG,
  HTPR_10873_RATE_LIMIT_HEADERS_FLAG,
} from '@/lib/flags/keys';
import { createHash } from 'crypto';
import { getRedis } from '@/lib/redis';
import { decideMcpRateLimit, MCP_RATE_LIMIT_WINDOW_SECONDS } from '@/lib/mcp/rateLimitDecision';
import { plainRateLimitReply, reportedRateLimitReply, type McpRateLimitReply } from '@/lib/mcp/rateLimitHeaders';
import { extractBearerToken, validateMcpAuth } from './session';
import type { McpAuthContext } from './types';
import { getMcpOperationContext } from '../operationContext';

export type McpRateLimitBudget = { standard: number; agent: number }

const LEGACY_BUDGET: McpRateLimitBudget = { standard: 120, agent: 600 }
const RELAXED_BUDGET: McpRateLimitBudget = { standard: 600, agent: 2400 }
const BUDGET_FLAG_TTL_MS = 30_000
const MAX_LOCAL_COUNTS = 1_000

function envLimit(name: string): number | undefined {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : undefined
}

export function mcpRateLimitBudget(relaxed: boolean): McpRateLimitBudget {
  const base = relaxed ? RELAXED_BUDGET : LEGACY_BUDGET
  return {
    standard: envLimit('MCP_RATE_LIMIT_PER_MINUTE') ?? base.standard,
    agent: envLimit('MCP_AGENT_RATE_LIMIT_PER_MINUTE') ?? base.agent,
  }
}

const relaxedBudgetDecisions = new Map<number, { budget: McpRateLimitBudget; expiresAt: number }>()

async function relaxedRateLimitBudget(userId: number): Promise<McpRateLimitBudget> {
  const cached = relaxedBudgetDecisions.get(userId)
  if (cached && cached.expiresAt > Date.now()) return cached.budget
  const { isFeatureEnabled } = await import('@/lib/flags')
  if (typeof isFeatureEnabled !== 'function') return mcpRateLimitBudget(false)
  const relaxed = await isFeatureEnabled(HTPR_10150_RELAXED_MCP_RATE_LIMITS_FLAG, userId)
  const budget = relaxed ? mcpRateLimitBudget(true) : mcpRateLimitBudget(false)
  if (relaxedBudgetDecisions.size >= MAX_LOCAL_COUNTS) relaxedBudgetDecisions.clear()
  relaxedBudgetDecisions.set(userId, { budget, expiresAt: Date.now() + BUDGET_FLAG_TTL_MS })
  return budget
}

const replyDecisions = new Map<number, { reply: McpRateLimitReply; expiresAt: number }>()

function rememberReply(userId: number, reply: McpRateLimitReply): McpRateLimitReply {
  if (replyDecisions.size >= MAX_LOCAL_COUNTS) replyDecisions.clear()
  replyDecisions.set(userId, { reply, expiresAt: Date.now() + BUDGET_FLAG_TTL_MS })
  return reply
}

async function rateLimitReply(userId: number): Promise<McpRateLimitReply> {
  const cached = replyDecisions.get(userId)
  if (cached && cached.expiresAt > Date.now()) return cached.reply
  try {
    const { isFeatureEnabled } = await import('@/lib/flags')
    if (typeof isFeatureEnabled !== 'function') return plainRateLimitReply
    const reported = await isFeatureEnabled(HTPR_10873_RATE_LIMIT_HEADERS_FLAG, userId)
    return reported ? rememberReply(userId, reportedRateLimitReply) : rememberReply(userId, plainRateLimitReply)
  } catch (error) {
    console.warn('[MCP Rate Limit] header flag lookup failed, sending plain replies:', error)
    return plainRateLimitReply
  }
}

const agentCounts = new Map<string, { count: number; authenticated: boolean }>()
let agentOverflow = 0
let localWindowStart: number | undefined

function unverifiedUserId(token: string): number {
  const parts = token.split('.')
  if (parts.length !== 3) return 0
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { userId?: unknown }
    return typeof payload.userId === 'number' && Number.isFinite(payload.userId) ? payload.userId : 0
  } catch {
    return 0
  }
}

function evictUnauthenticated(onlyOneShot: boolean): boolean {
  let older: string | undefined
  for (const [candidate, entry] of agentCounts) {
    if (entry.authenticated) continue
    if (entry.count === 1) {
      agentCounts.delete(candidate)
      return true
    }
    if (!onlyOneShot && older === undefined) older = candidate
  }
  if (older === undefined) return false
  agentCounts.delete(older)
  return true
}

function rememberAgentCount(key: string, authenticated: boolean): number {
  const seen = agentCounts.get(key)
  if (seen !== undefined) {
    const count = seen.count + 1
    agentCounts.delete(key)
    agentCounts.set(key, { count, authenticated: seen.authenticated || authenticated })
    return count
  }
  if (agentCounts.size >= MAX_LOCAL_COUNTS) {
    if (authenticated) {
      if (!evictUnauthenticated(false)) {
        const oldest = agentCounts.keys().next().value
        if (oldest !== undefined) agentCounts.delete(oldest)
      }
    } else if (!evictUnauthenticated(true)) {
      agentOverflow += 1
      return agentOverflow
    }
  }
  agentCounts.set(key, { count: 1, authenticated })
  return 1
}

export function rateLimitSkipsUpstash(token: string): boolean {
  if (token.startsWith('htk_')) return true
  const parts = token.split('.')
  if (parts.length !== 3) return false
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { agentId?: unknown }
    return typeof payload.agentId === 'string' && payload.agentId.length > 0
  } catch {
    return false
  }
}

async function resolveAuthContext(
  resolveAuth?: () => Promise<McpAuthContext | null>,
): Promise<McpAuthContext | null | undefined> {
  if (!resolveAuth) return undefined
  try {
    return await resolveAuth()
  } catch {
    return null
  }
}

function authenticatedUserId(ctx: McpAuthContext | null | undefined): number {
  return typeof ctx?.user?.id === 'number' && Number.isFinite(ctx.user.id) ? ctx.user.id : 0
}

async function agentRateLimitSkipsUpstash(
  token: string,
  ctx: McpAuthContext | null | undefined,
): Promise<{ skip: boolean; authenticated: boolean }> {
  if (!rateLimitSkipsUpstash(token)) return { skip: false, authenticated: false }
  const { isFeatureEnabled } = await import('@/lib/flags')
  if (typeof isFeatureEnabled !== 'function') return { skip: true, authenticated: false }
  const { releaseFlagSnapshotUnless, withFeatureFlagSnapshot } = await import('@/lib/flags/modeCache')
  const resolvedUserId = authenticatedUserId(ctx)
  const authenticated = resolvedUserId !== 0
  if (ctx !== undefined && !authenticated) return { skip: true, authenticated: false }
  const userId = authenticated ? resolvedUserId : unverifiedUserId(token)
  const audience = token.startsWith('htk_') ? 'cli' : 'agent'
  const skip = await withFeatureFlagSnapshot(
    () => Promise.resolve(true),
    audience,
  )
  releaseFlagSnapshotUnless(skip)
  return { skip, authenticated: skip && authenticated }
}

export function classifyMcpRateLimitCount(
  count: number,
  budget: McpRateLimitBudget
): 'allow' | 'resolve-tier' | 'block' {
  if (count <= Math.min(budget.standard, budget.agent)) return 'allow'
  if (count > budget.agent) return 'block'
  return 'resolve-tier'
}

export async function checkMcpRateLimit(
  request: NextRequest,
  resolveAuth?: () => Promise<McpAuthContext | null>,
): Promise<NextResponse | null> {
  if (getMcpOperationContext(request)?.rateLimitChecked) return null
  const token = extractBearerToken(request.headers.get('Authorization'))
  if (!token) return null

  try {
    const tokenHash = createHash('sha256').update(token).digest('hex')
    const nowSeconds = Math.floor(Date.now() / 1000)
    const windowStartSeconds = Math.floor(nowSeconds / MCP_RATE_LIMIT_WINDOW_SECONDS) * MCP_RATE_LIMIT_WINDOW_SECONDS
    const key = `mcp:ratelimit:${tokenHash}:${windowStartSeconds}`

    if (localWindowStart !== windowStartSeconds) {
      agentCounts.clear()
      agentOverflow = 0
      localWindowStart = windowStartSeconds
    }
    const unverified = unverifiedUserId(token)
    let resolvedAuth: McpAuthContext | null | undefined
    let authAttempted = false
    const auth = async (): Promise<McpAuthContext | null | undefined> => {
      if (!authAttempted) {
        authAttempted = true
        resolvedAuth = await resolveAuthContext(resolveAuth)
      }
      return resolvedAuth
    }
    const authContext = rateLimitSkipsUpstash(token) ? await auth() : undefined
    const userId = authenticatedUserId(authContext) || unverified
    const [budget, reply] = await Promise.all([relaxedRateLimitBudget(userId), rateLimitReply(userId)])
    const agentLimit = await agentRateLimitSkipsUpstash(token, authContext)
    if (agentLimit.skip) {
      const count = rememberAgentCount(key, agentLimit.authenticated)
      return reply(request, decideMcpRateLimit(count, budget.agent, windowStartSeconds, nowSeconds))
    }
    const redis = await getRedis()
    const count = await redis.incr(key)
    if (count === 1) await redis.expire(key, MCP_RATE_LIMIT_WINDOW_SECONDS)

    const countOutcome = classifyMcpRateLimitCount(count, budget)
    let limit = countOutcome === 'allow' ? Math.min(budget.standard, budget.agent) : budget.agent
    if (countOutcome === 'resolve-tier') {
      const ctx = authContext !== undefined ? authContext : await auth()
      limit = resolveMcpRateLimit(ctx === undefined ? await validateMcpAuth(request) : ctx, token, budget)
    }

    return reply(request, decideMcpRateLimit(count, limit, windowStartSeconds, nowSeconds))
  } catch (err) {
    console.warn('[MCP Rate Limit] Redis check failed, failing open:', err)
    return null
  }
}

export function resolveMcpRateLimit(ctx: McpAuthContext | null, token: string, budget: McpRateLimitBudget): number {
  const isAgentTier = ctx !== null && (ctx.agentId !== null || token.startsWith('htk_'))
  return isAgentTier ? budget.agent : budget.standard
}
