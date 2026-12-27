import type { AgentId, UserId } from "@/lib/ids"
import { RefusalError, ServerError, refusalOf } from '@/lib/api/refusal'
import type { AgentTokenTeamScope } from "@/lib/mcp/auth/types"
import { authorizeIdempotencyReplay } from "./authorizeReplay"
export { IdempotencyAccessError } from "./authorizeReplay"
import crypto from 'crypto'
import { getRedis } from '@/lib/redis'

const DEFAULT_TTL_SECONDS = 86_400
const MCP_INVOCATION_TTL_SECONDS = 1_200
const IDEMPOTENCY_KEY_MAX_LEN = 256
const REDIS_PREFIX = 'mcp:idempotency:'

export function normalizeIdempotencyKey(
  headerValue: string | null | undefined
): string | null {
  if (headerValue == null || headerValue.trim() === '') {
    return null
  }

  const trimmed = headerValue.trim()
  if (trimmed.length > IDEMPOTENCY_KEY_MAX_LEN) {
    throw new RefusalError({ status: 400, reason: 'invalid_field', field: 'Idempotency-Key',
      message: `Idempotency-Key must be at most ${IDEMPOTENCY_KEY_MAX_LEN} characters` })
  }

  return trimmed
}

export function createIdempotencyRedisKey(
  operation: string,
  userId: UserId | number,
  clientKey: string,
  agentId?: AgentId | string | null,
  teamScope?: AgentTokenTeamScope | null,
): string {
  const basis = JSON.stringify({
    operation,
    userId,
    ...(agentId ? { agentId } : {}),
    ...(teamScope != null ? { teamScope } : {}),
    key: clientKey,
  })
  const digest = crypto.createHash('sha256').update(basis).digest('hex')
  return `${REDIS_PREFIX}${operation}:v2:${digest}`
}

function hashRequestBody(requestBody: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify({ body: requestBody })).digest('hex')
}

export function createIdempotencyRecord(requestBody: unknown, response?: object): string {
  return JSON.stringify({ bodyHash: hashRequestBody(requestBody), ...(response ? { response } : {}) })
}

export type IdempotencyResult<T extends object> = T & {
  idempotent_replayed?: true
}

export class IdempotencyInProgressError extends RefusalError {
  constructor(operation: string) {
    super({ status: 409, reason: 'idempotency_in_progress',
      message: `A request with this Idempotency-Key is already in progress for ${operation}. Retry shortly.` })
    this.name = 'IdempotencyInProgressError'
  }
}

export class IdempotencyKeyMismatchError extends RefusalError {
  constructor() {
    super({ status: 422, reason: 'idempotency_key_mismatch', field: 'Idempotency-Key', forwarded: true,
      message: 'This Idempotency-Key was already used with a different request body. Use a new key for a new request, or resend the original body.' })
    this.name = 'IdempotencyKeyMismatchError'
  }
}

export class IdempotencyOutcomeUnknownError extends RefusalError {
  constructor() {
    super({ status: 409, reason: 'idempotency_outcome_unknown',
      message: 'An earlier request with this Idempotency-Key failed partway and may have been saved. Check whether it was saved, then use a new key if you still need it.' })
    this.name = 'IdempotencyOutcomeUnknownError'
  }
}

export class IdempotencyStoreUnavailableError extends RefusalError {
  constructor() {
    super({ status: 503, reason: 'idempotency_store_unavailable', retryAfterSeconds: 2,
      message: 'Duplicate protection is temporarily unavailable, so this request was not run. Retry shortly with the same Idempotency-Key.' })
    this.name = 'IdempotencyStoreUnavailableError'
  }
}

const DERIVED_KEY_PREFIX = 'mcp-invocation-'
const PENDING_TTL_SECONDS = 300
const WAIT_TOTAL_MS = 3000
const WAIT_INTERVAL_MS = 150

const UNEXPECTED_ERRORS = new Set<unknown>([
  Error, TypeError, RangeError, ReferenceError, SyntaxError, AggregateError,
])

export type KeepClaim = () => void

function writeMayHaveLanded(error: unknown): boolean {
  if (refusalOf(error)) return false
  if (!(error instanceof Error)) return true
  return error instanceof ServerError || 'clientVersion' in error || UNEXPECTED_ERRORS.has(error.constructor)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function isObject(value: unknown): value is object {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function replayIfCached<T extends object>(
  raw: string | null,
  bodyHash: string
): IdempotencyResult<T> | null {
  if (!raw) return null
  let record: unknown
  try {
    record = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(record) || !('bodyHash' in record)) return null
  if (record.bodyHash !== bodyHash) throw new IdempotencyKeyMismatchError()
  if ('outcomeUnknown' in record) throw new IdempotencyOutcomeUnknownError()
  if (!('response' in record) || !isObject(record.response)) return null
  return { ...(record.response as T), idempotent_replayed: true }
}

export async function withIdempotency<T extends object>(
  operation: string,
  userId: UserId | number,
  clientKey: string | null,
  requestBodyForHashing: unknown,
  producer: (keepClaim: KeepClaim) => Promise<T>,
  agentId?: AgentId | string | null,
  teamScope?: AgentTokenTeamScope | null,
): Promise<IdempotencyResult<T>> {
  if (!clientKey) {
    return producer(() => {})
  }

  const redisKey = createIdempotencyRedisKey(
    operation,
    userId,
    clientKey,
    agentId, teamScope
  )
  const bodyHash = hashRequestBody(requestBodyForHashing)
  const completedTtlSeconds = clientKey.startsWith(DERIVED_KEY_PREFIX)
    ? MCP_INVOCATION_TTL_SECONDS
    : DEFAULT_TTL_SECONDS

  let redis: Awaited<ReturnType<typeof getRedis>>
  let claimed = false
  try {
    redis = await getRedis()

    const existing = replayIfCached<T>(await redis.get(redisKey), bodyHash)
    if (existing) {
      await authorizeIdempotencyReplay(existing, { userId, agentId, teamScope })
      return existing
    }

    const ok = await redis.set(
      redisKey,
      createIdempotencyRecord(requestBodyForHashing),
      'EX',
      PENDING_TTL_SECONDS,
      'NX'
    )
    claimed = ok === 'OK'

    if (!claimed) {
      const deadline = WAIT_TOTAL_MS
      for (let waited = 0; waited < deadline; waited += WAIT_INTERVAL_MS) {
        await sleep(WAIT_INTERVAL_MS)
        const raw = await redis.get(redisKey)
        const replay = replayIfCached<T>(raw, bodyHash)
        if (replay) {
          await authorizeIdempotencyReplay(replay, { userId, agentId, teamScope })
          return replay
        }
        if (raw == null) break
      }
      throw new IdempotencyInProgressError(operation)
    }
  } catch (error) {
    if (error instanceof RefusalError) throw error
    console.warn(
      `[MCP ${operation}] Redis idempotency claim failed (refusing keyed write):`,
      error
    )
    throw new IdempotencyStoreUnavailableError()
  }

  let claimKept = false
  const keepClaim = () => { claimKept = true }

  try {
    const result = await producer(keepClaim)
    try {
      await redis.set(
        redisKey,
        createIdempotencyRecord(requestBodyForHashing, result),
        'EX',
        completedTtlSeconds
      )
    } catch (error) {
      console.warn(
        `[MCP ${operation}] Redis idempotency publish failed (write still succeeded):`,
        error
      )
    }
    return result
  } catch (error) {
    try {
      if (claimKept || writeMayHaveLanded(error)) {
        await redis.set(
          redisKey,
          JSON.stringify({ bodyHash, outcomeUnknown: true }),
          'EX',
          PENDING_TTL_SECONDS
        )
      } else {
        await redis.del(redisKey)
      }
    } catch (settleError) {
      console.warn("[idempotencyStore] Could not settle the claim after a failed write", settleError instanceof Error ? settleError.message : "unknown")
    }
    throw error
  }
}
