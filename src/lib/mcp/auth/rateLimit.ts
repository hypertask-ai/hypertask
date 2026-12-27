import type { UserId } from '@/lib/ids';
import type { NextRequest, NextResponse } from 'next/server';
import {
  HTPR_10150_RELAXED_MCP_RATE_LIMITS_FLAG,
  HTPR_10873_RATE_LIMIT_HEADERS_FLAG,
  HTPR_10896_SHARED_AGENT_RATE_LIMIT_FLAG,
} from '@/lib/flags/keys';
import { HTPR_11108_USER_RATE_LIMIT_FALLBACK_FLAG } from '@/lib/flags/definitions/htpr-11108-user-rate-limit-fallback';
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
const SHARED_COUNT_TIMEOUT_MS = 1_000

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

async function relaxedRateLimitBudget(userId: UserId | number): Promise<McpRateLimitBudget> {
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

function rememberReply(userId: UserId | number, reply: McpRateLimitReply): McpRateLimitReply {
  if (replyDecisions.size >= MAX_LOCAL_COUNTS) replyDecisions.clear()
  replyDecisions.set(userId, { reply, expiresAt: Date.now() + BUDGET_FLAG_TTL_MS })
  return reply
}

async function rateLimitReply(userId: UserId | number): Promise<McpRateLimitReply> {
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

const localCounts = new Map<string, { count: number; authenticated: boolean }>()
let localOverflow = 0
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
  for (const [candidate, entry] of localCounts) {
    if (entry.authenticated) continue
    if (entry.count === 1) {
      localCounts.delete(candidate)
      return true
    }
    if (!onlyOneShot && older === undefined) older = candidate
  }
  if (older === undefined) return false
  localCounts.delete(older)
  return true
}

function rememberLocalCount(key: string, authenticated: boolean): number {
  const seen = localCounts.get(key)
  if (seen !== undefined) {
    const count = seen.count + 1
    localCounts.delete(key)
    localCounts.set(key, { count, authenticated: seen.authenticated || authenticated })
    return count
  }
  if (localCounts.size >= MAX_LOCAL_COUNTS) {
    if (authenticated) {
      if (!evictUnauthenticated(false)) {
        const oldest = localCounts.keys().next().value
        if (oldest !== undefined) localCounts.delete(oldest)
      }
    } else if (!evictUnauthenticated(true)) {
      localOverflow += 1
      return localOverflow
    }
  }
  localCounts.set(key, { count: 1, authenticated })
  return 1
}

export function isAgentRateLimitToken(token: string): boolean {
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

type CallCounter = (key: string, isAuthenticated: () => Promise<boolean>) => Promise<number>

const countCallLocally: CallCounter = async (key, isAuthenticated) => rememberLocalCount(key, await isAuthenticated())

async function incrementSharedCount(key: string): Promise<number> {
  const redis = await getRedis()
  const count = await redis.incr(key)
  if (count === 1) await redis.expire(key, MCP_RATE_LIMIT_WINDOW_SECONDS)
  return count
}

const countCallInSharedRedisOnly: CallCounter = async (key) => incrementSharedCount(key)

const countCallInSharedRedis: CallCounter = async (key, isAuthenticated) => {
  try {
    const { flagCacheCommand } = await import('@/lib/flags/modeCache')
    return await flagCacheCommand(incrementSharedCount(key), SHARED_COUNT_TIMEOUT_MS)
  } catch (error) {
    console.warn('[MCP Rate Limit] shared count failed, counting in this process:', error)
    return rememberLocalCount(key, await isAuthenticated())
  }
}

const counterDecisions = new Map<number, { counter: CallCounter; expiresAt: number }>()

function rememberCounter(userId: UserId | number, counter: CallCounter): CallCounter {
  if (counterDecisions.size >= MAX_LOCAL_COUNTS) counterDecisions.clear()
  counterDecisions.set(userId, { counter, expiresAt: Date.now() + BUDGET_FLAG_TTL_MS })
  return counter
}

async function agentCallCounter(userId: UserId | number): Promise<CallCounter> {
  const cached = counterDecisions.get(userId)
  if (cached && cached.expiresAt > Date.now()) return cached.counter
  try {
    const { isFeatureEnabled } = await import('@/lib/flags')
    if (typeof isFeatureEnabled !== 'function') return countCallLocally
    const shared = await isFeatureEnabled(HTPR_10896_SHARED_AGENT_RATE_LIMIT_FLAG, userId)
    return shared ? rememberCounter(userId, countCallInSharedRedis) : rememberCounter(userId, countCallLocally)
  } catch (error) {
    console.warn('[MCP Rate Limit] shared count flag lookup failed, counting in this process:', error)
    return countCallLocally
  }
}

const userCounterDecisions = new Map<number, { counter: CallCounter; expiresAt: number }>()

function rememberUserCounter(userId: UserId | number, counter: CallCounter): CallCounter {
  if (userCounterDecisions.size >= MAX_LOCAL_COUNTS) userCounterDecisions.clear()
  userCounterDecisions.set(userId, { counter, expiresAt: Date.now() + BUDGET_FLAG_TTL_MS })
  return counter
}

async function userCallCounter(userId: UserId | number): Promise<CallCounter> {
  const cached = userCounterDecisions.get(userId)
  if (cached && cached.expiresAt > Date.now()) return cached.counter
  try {
    const { isFeatureEnabled } = await import('@/lib/flags')
    if (typeof isFeatureEnabled !== 'function') return countCallInSharedRedis
    const fallback = await isFeatureEnabled(HTPR_11108_USER_RATE_LIMIT_FALLBACK_FLAG, userId)
    return fallback ? rememberUserCounter(userId, countCallInSharedRedis) : rememberUserCounter(userId, countCallInSharedRedisOnly)
  } catch (error) {
    console.warn('[MCP Rate Limit] user fallback flag lookup failed, counting in this process:', error)
    return countCallInSharedRedis
  }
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
      localCounts.clear()
      localOverflow = 0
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
    const isAgentToken = isAgentRateLimitToken(token)
    const authContext = isAgentToken ? await auth() : undefined
    const isAuthenticated = async () => authenticatedUserId(await auth()) !== 0
    const loginFailed = authContext !== undefined && !(await isAuthenticated())
    const userId = authenticatedUserId(authContext) || unverified
    const [budget, reply, countAgentCall, countUserCall] = await Promise.all([
      relaxedRateLimitBudget(userId),
      rateLimitReply(userId),
      isAgentToken && !loginFailed ? agentCallCounter(userId) : countCallLocally,
      isAgentToken ? countCallInSharedRedisOnly : userCallCounter(userId),
    ])
    if (isAgentToken) {
      const count = await countAgentCall(key, isAuthenticated)
      return reply(request, decideMcpRateLimit(count, budget.agent, windowStartSeconds, nowSeconds))
    }
    const count = await countUserCall(key, isAuthenticated)

    const countOutcome = classifyMcpRateLimitCount(count, budget)
    let limit = countOutcome === 'allow' ? Math.min(budget.standard, budget.agent) : budget.agent
    if (countOutcome === 'resolve-tier') {
      const ctx = authContext !== undefined ? authContext : await auth()
      limit = resolveMcpRateLimit(ctx === undefined ? await validateMcpAuth(request) : ctx, token, budget)
    }

    return reply(request, decideMcpRateLimit(count, limit, windowStartSeconds, nowSeconds))
  } catch (err) {
    console.warn('[MCP Rate Limit] check failed, failing open:', err)
    return null
  }
}

export function resolveMcpRateLimit(ctx: McpAuthContext | null, token: string, budget: McpRateLimitBudget): number {
  const isAgentTier = ctx !== null && (ctx.agentId !== null || token.startsWith('htk_'))
  return isAgentTier ? budget.agent : budget.standard
}
