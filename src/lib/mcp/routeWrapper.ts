import { withAgentScopeRequest, prepareAgentScope } from "@/lib/auth/agentScope";
import { queueRestFailure } from '@/lib/aiFeedback/automatic'
import { AsyncLocalStorage } from 'node:async_hooks'
import jwt from 'jsonwebtoken'
import type { NextRequest, NextResponse } from 'next/server'
import { unexpectedErrorProblem, withProblemContentType } from '@/lib/api/problemDetails'
import { refusalOf, refusalResponse } from '@/lib/api/refusal'
import { attachRequestId } from '@/lib/api/requestId'
import {
  checkMcpRateLimit,
  mcpUnauthorizedResponse,
  validateManagementOrSessionAuth,
  validateMcpAuth,
} from '@/lib/mcp/auth'
import type { McpAuthContext, McpAuthFailureSnapshot, McpAuthTimings, ValidateMcpAuthOptions } from './auth/types'
import { mayCarryJsonBody, rejectNulBody, rejectNulQuery, rejectUnknownRouteBody, rejectUnknownRouteQuery } from '@/lib/mcp/routeQuery'
import { withRateLimitHeaders } from '@/lib/mcp/rateLimitHeaders'
import { readJsonBody } from '@/lib/mcp/readJsonBody'
import { getMcpOperationContext } from './operationContext'
import { withAdoptedAgentMutationLease } from '@/lib/mcp/tasks/agentMutationLeaseAdoption'
import { createMcpDbTiming, mcpDbTimings, mcpDbTimingHeader } from './dbTiming'
import { reportMcpOperationCrash, reportUnexplainedMcpServerError } from './operationCrashReport'

const instanceStarted = performance.now()

export function shouldUseMcpRouteWrapper(request: NextRequest): boolean {
  const token = request.headers?.get?.('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
  if (!token || /^(htk_|htmk_|httk_)/.test(token)) return false
  let candidate: unknown
  try {
    candidate = (jwt.decode(token) as jwt.JwtPayload | null)?.userId
  } catch {
    return false
  }
  return typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate > 0
}

type RouteScope = {
  originalRequest: NextRequest
  request: NextRequest
  auth?: Promise<McpAuthContext | null>
  rate?: ReturnType<typeof checkMcpRateLimit>
  json?: Promise<unknown>
  failure: McpAuthFailureSnapshot
  timings: McpAuthTimings & { authMs?: number; rateMs?: number }
}
const routeScopes = new AsyncLocalStorage<RouteScope>()

function serverTimingHeader(timings: RouteScope['timings'], started: number, wrappedStarted: number, finished: number): string {
  const handlerMs = Math.max(0, finished - wrappedStarted - (timings.authMs ?? 0) - (timings.rateMs ?? 0))
  return [
    ['auth', timings.authMs],
    ['auth_jwt', timings.jwtMs],
    ['auth_db', timings.dbMs],
    ['ratelimit', timings.rateMs],
    ['handler', handlerMs],
    ['wrap_flag', wrappedStarted - started],
    ['total', finished - started],
    ['age', finished - instanceStarted],
  ]
    .filter((phase): phase is [string, number] => phase[1] !== undefined)
    .map(([name, ms]) => `${name};dur=${ms.toFixed(1)}`)
    .join(', ')
}

async function timed<T>(record: (ms: number) => void, run: () => Promise<T>): Promise<T> {
  const started = performance.now()
  try {
    return await run()
  } finally {
    record(performance.now() - started)
  }
}

function scopeFor(request: NextRequest): RouteScope | undefined {
  const scope = routeScopes.getStore()
  return scope?.request === request ? scope : undefined
}

const REJECTED_TOKEN = 'error="invalid_token"'

function bearerChallenge(request: NextRequest): string {
  const origin = URL.canParse(request.url) ? request.url : 'https://app.hypertask.ai'
  const metadata = new URL('/.well-known/oauth-protected-resource', origin).href
  const rejected = request.headers?.get?.('Authorization') ? ` ${REJECTED_TOKEN},` : ''
  return `Bearer realm="Hypertask API",${rejected} resource_metadata="${metadata}"`
}

function withBearerChallenge<T>(result: T, request: NextRequest): T {
  if (!(result instanceof Response) || result.status !== 401) return result
  const challenge = result.headers.get('WWW-Authenticate')
  if (challenge && !challenge.includes(REJECTED_TOKEN)) return result
  result.headers.set('WWW-Authenticate', bearerChallenge(request))
  return result
}

function withPrivateCacheDefault<T>(result: T): T {
  if (!(result instanceof Response) || result.headers.has('Cache-Control')) return result
  try {
    result.headers.set('Cache-Control', 'private, no-store')
  } catch (error) {
    console.warn('[mcpRouteWrapper] Could not set the Cache-Control header', error instanceof Error ? error.message : String(error))
  }
  return result
}

const reportedServerFaults = new WeakSet<Request>()

export function reportServerFault(request: Request, error: unknown): void {
  if (reportedServerFaults.has(request)) return
  reportedServerFaults.add(request)
  console.error('[MCP] operation failed', error)
  reportMcpOperationCrash(request, error)
  try {
    queueRestFailure(request, 500)
  } catch (error) {
    console.warn("[mcpRouteWrapper] Could not queue the server fault", error instanceof Error ? error.message : String(error))
  }
}

const MANAGEMENT_ROUTE = /^\/api\/(?:mcp|v1)\/admin\//
const AGENT_ROUTE = /^\/api\/(?:mcp|v1)\/agents\//

async function refuseUnknownBodyFields(request: NextRequest): Promise<NextResponse | null> {
  const refused = mayCarryJsonBody(request) ? await rejectUnknownRouteBody(request) : null
  if (!refused) return null
  const { pathname } = new URL(request.url)
  const caller = MANAGEMENT_ROUTE.test(pathname)
    ? await validateManagementOrSessionAuth(request, 'write')
    : await validateMcpRouteAuth(request, { deferManagementPermissionCheck: AGENT_ROUTE.test(pathname) })
  if (!caller) return null
  return (await checkMcpRouteRateLimit(request)) ?? refused
}

export function wrapMcpRoute<Args extends unknown[], Result>(
  legacy: (request: NextRequest, ...args: Args) => Promise<Result>,
): (request: NextRequest, ...args: Args) => Promise<Result | NextResponse> {
  return async (request, ...args) => attachRequestId(request, withPrivateCacheDefault(await withAgentScopeRequest(request, async () => {
    const started = performance.now()
    const operationContext = getMcpOperationContext(request)
    const nulInput = rejectNulQuery(request) ?? (mayCarryJsonBody(request) ? await rejectNulBody(request) : null)
    if (nulInput) return nulInput
    const unknownQuery = operationContext ? null : rejectUnknownRouteQuery(request)
    if (unknownQuery) return unknownQuery
    const execute = async (input: NextRequest) => {
      try {
        if (operationContext) await prepareAgentScope(operationContext.auth.user.id, operationContext.auth.agentId)
        const response = (operationContext ? null : await refuseUnknownBodyFields(input)) ?? await legacy(input, ...args)
        const result = withBearerChallenge(withRateLimitHeaders(await withProblemContentType(response, request), input, request), request)
        if (result instanceof Response && result.status >= 500 && !reportedServerFaults.has(input)) {
          try {
            queueRestFailure(request, result.status)
          } catch (error) {
            console.warn("[mcpRouteWrapper] Could not queue the failed response", error instanceof Error ? error.message : String(error))
          }
          reportUnexplainedMcpServerError(input, result.status)
        }
        return result
      } catch (error) {
        const refusal = refusalOf(error)
        if (refusal) {
          console.warn('[MCP] caller refusal', refusal)
          return withBearerChallenge(withRateLimitHeaders(refusalResponse(refusal, request), input, request), request)
        }
        reportServerFault(input, error)
        if (operationContext) throw error
        return withRateLimitHeaders(unexpectedErrorProblem(request), input, request)
      }
    }
    if (operationContext || !shouldUseMcpRouteWrapper(request)) return execute(request)
    const wrappedStarted = performance.now()
    const scope: RouteScope = { originalRequest: request, request, failure: {}, timings: {} }
    const wrappedRequest = new Proxy(request, {
      get(target, property) {
        if (property === 'json') return () => scope.json ??= target.json()
        const value = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    scope.request = wrappedRequest
    const dbTiming = createMcpDbTiming()
    const result = await mcpDbTimings.run(dbTiming, () => routeScopes.run(scope, () => execute(wrappedRequest)))
    try {
      if (result instanceof Response) {
        result.headers.set('Server-Timing', serverTimingHeader(scope.timings, started, wrappedStarted, performance.now()) + `, ${mcpDbTimingHeader(dbTiming)}`)
      }
    } catch (error) {
      console.warn("[mcpRouteWrapper] Could not set the Server-Timing header", error instanceof Error ? error.message : String(error))
    }
    return result
  })))
}

export function validateMcpRouteAuth(request: NextRequest, options: ValidateMcpAuthOptions = {}) {
  const scope = scopeFor(request)
  if (!scope) return validateMcpAuth(request, options)
  return scope.auth ??= timed(ms => { scope.timings.authMs = ms }, () => validateMcpAuth(scope.originalRequest, {
    ...options,
    boundedLogging: true,
    failureSnapshot: scope.failure,
    timings: scope.timings,
  }))
}

export function checkMcpRouteRateLimit(request: NextRequest) {
  const scope = scopeFor(request)
  if (!scope) return checkMcpRateLimit(request)
  return scope.rate ??= timed(ms => { scope.timings.rateMs = ms }, () =>
    checkMcpRateLimit(scope.originalRequest, () => validateMcpRouteAuth(request)))
}

export function mcpRouteUnauthorizedResponse(
  request: NextRequest,
  db?: Parameters<typeof mcpUnauthorizedResponse>[1],
) {
  const scope = scopeFor(request)
  return scope
    ? mcpUnauthorizedResponse(scope.originalRequest, db, scope.failure)
    : mcpUnauthorizedResponse(request, db)
}

export const readMcpRouteJsonBody: typeof readJsonBody = (request, errors) => readJsonBody(request, errors)

export const withMcpRouteMutationLease: typeof withAdoptedAgentMutationLease = (db, actor, run) =>
  withAdoptedAgentMutationLease(db, actor, run)
