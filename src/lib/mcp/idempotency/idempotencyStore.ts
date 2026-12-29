import type { AgentId, UserId } from "@/lib/ids"
import { RefusalError, ServerError, refusalOf } from '@/lib/api/refusal'
import type { AgentTokenTeamScope, McpAuthContext } from "@/lib/mcp/auth/types"
import type { BoardKnowledgePrincipal } from "@/lib/rag/retrieveBoardKnowledge"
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
  if (headerValue == null) return null

  const trimmed = headerValue.trim()
  if (trimmed === '') {
    throw new RefusalError({ status: 400, reason: 'invalid_field', field: 'Idempotency-Key',
      message: 'Idempotency-Key must not be blank. Leave the header out or give it a unique value.' })
  }
  if (trimmed.length > IDEMPOTENCY_KEY_MAX_LEN) {
    throw new RefusalError({ status: 400, reason: 'invalid_field', field: 'Idempotency-Key',
      message: `Idempotency-Key must be at most ${IDEMPOTENCY_KEY_MAX_LEN} characters` })
  }

  return trimmed
}

export function createIdempotencyRedisKey(
  operation: string,
  userId: UserId,
  clientKey: string,
  agentId?: AgentId | null,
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

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function sortObjectKeys(_key: string, value: unknown): unknown {
  return isObject(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value
}

function hashRequestBody(requestBody: unknown): string {
  return sha256(JSON.stringify({ body: requestBody }, sortObjectKeys))
}

function legacyHashRequestBody(requestBody: unknown): string {
  return sha256(JSON.stringify({ body: requestBody }))
}

export function createIdempotencyRecord(requestBody: unknown, response?: object): string {
  return JSON.stringify({ bodyHash: hashRequestBody(requestBody), ...(response ? { response } : {}) })
}

export type IdempotencyResult<T extends object> = T & {
  idempotent_replayed?: true
}

export class IdempotencyInProgressError extends RefusalError {
  constructor(operation: string) {
    super({ status: 409, reason: 'idempotency_in_progress', retryAfterSeconds: 2,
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
const PENDING_STALE_SECONDS = 900
const WAIT_TOTAL_MS = 3000
const WAIT_INTERVAL_MS = 150

const SETTLE_CLAIM_SCRIPT = `
local current = redis.call("GET", KEYS[1])
if current and current ~= ARGV[1] then return 0 end
if ARGV[2] == "" then return redis.call("DEL", KEYS[1]) end
redis.call("SET", KEYS[1], ARGV[2], "EX", ARGV[3])
return 1
`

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
  acceptedBodyHashes: readonly unknown[]
): IdempotencyResult<T> | null {
  if (!raw) return null
  let record: unknown
  try {
    record = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(record) || !('bodyHash' in record)) return null
  if (!acceptedBodyHashes.includes(record.bodyHash)) throw new IdempotencyKeyMismatchError()
  if ('outcomeUnknown' in record) throw new IdempotencyOutcomeUnknownError()
  if ('response' in record && isObject(record.response)) {
    return { ...(record.response as T), idempotent_replayed: true }
  }
  if ('startedAt' in record && Date.now() - Number(record.startedAt) > PENDING_STALE_SECONDS * 1000) {
    throw new IdempotencyOutcomeUnknownError()
  }
  return null
}

function createClaim(bodyHash: string): string {
  return JSON.stringify({ bodyHash, claimId: crypto.randomUUID(), startedAt: Date.now() })
}

export async function withIdempotency<T extends object>(
  operation: string,
  userId: McpAuthContext['user']['id'],
  clientKey: string | null,
  requestBodyForHashing: unknown,
  producer: (keepClaim: KeepClaim) => Promise<T>,
  agentId?: McpAuthContext['agentId'],
  teamScope?: AgentTokenTeamScope | null,
): Promise<IdempotencyResult<T>> {
  if (!clientKey) {
    return producer(() => {})
  }

  const redisKey = createIdempotencyRedisKey(
    operation,
    userId as UserId,
    clientKey,
    agentId as AgentId | null | undefined, teamScope
  )
  const bodyHash = hashRequestBody(requestBodyForHashing)
  const acceptedBodyHashes = [bodyHash, legacyHashRequestBody(requestBodyForHashing)]
  const claim = createClaim(bodyHash)
  const ttlSeconds = clientKey.startsWith(DERIVED_KEY_PREFIX)
    ? MCP_INVOCATION_TTL_SECONDS
    : DEFAULT_TTL_SECONDS

  let redis: Awaited<ReturnType<typeof getRedis>>
  try {
    redis = await getRedis()

    for (let waited = 0; ; waited += WAIT_INTERVAL_MS) {
      const raw = await redis.get(redisKey)
      if (raw === claim) break
      const replay = replayIfCached<T>(raw, acceptedBodyHashes)
      if (replay) {
        await authorizeIdempotencyReplay(replay, { userId, agentId, teamScope } as BoardKnowledgePrincipal)
        return replay
      }
      if (raw == null && await redis.set(redisKey, claim, 'EX', ttlSeconds, 'NX') === 'OK') break
      if (waited >= WAIT_TOTAL_MS) throw new IdempotencyInProgressError(operation)
      await sleep(WAIT_INTERVAL_MS)
    }
  } catch (error) {
    if (error instanceof RefusalError) throw error
    console.warn(
      `[MCP ${operation}] Idempotency claim failed (refusing keyed write):`,
      error
    )
    throw new IdempotencyStoreUnavailableError()
  }

  const settleClaim = (next: string) =>
    redis.eval(SETTLE_CLAIM_SCRIPT, 1, redisKey, claim, next, ttlSeconds)

  let claimKept = false
  const keepClaim = () => { claimKept = true }

  try {
    const result = await producer(keepClaim)
    try {
      await settleClaim(createIdempotencyRecord(requestBodyForHashing, result))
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
        await settleClaim(JSON.stringify({ bodyHash, outcomeUnknown: true }))
      } else {
        await settleClaim('')
      }
    } catch (settleError) {
      console.warn("[idempotencyStore] Could not settle the claim after a failed write", settleError instanceof Error ? settleError.message : "unknown")
    }
    throw error
  }
}
