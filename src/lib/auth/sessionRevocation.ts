import type { UserId } from '@/lib/ids'
import { createHash } from 'crypto'
import { cache } from 'react'

import { SESSION_TTL_SECONDS, sessionRevocationClaims } from '@/lib/auth/session'
import { HTPR_11119_END_UNPROVEN_SESSIONS_FLAG } from '@/lib/flags/definitions/htpr-11119-end-unproven-sessions'
import { HTPR_11130_AUTH_LIMITS_FLAG } from '@/lib/flags/definitions/htpr-11130-auth-limits'
import { getRedis } from '@/lib/redis'

const revokedTokens = new Map<string, number>()
const READ_DEADLINE_MS = 300
const WRITE_DEADLINE_MS = 500

const userRevokedBeforeKey = (userId: UserId | number) => `ht_session:user-revoked-before:${userId}`

function verifiedToken(token: string | undefined) {
  const claims = sessionRevocationClaims(token)
  if (!claims || !token) return null

  const fingerprint = createHash('sha256').update(token.split('.')[0]).digest('hex')
  return {
    fingerprint,
    exp: claims.expiresAt,
    userId: claims.userId,
    issuedAt: claims.issuedAt,
  }
}

export function sessionTokenFingerprint(token: string | undefined): string | null {
  return verifiedToken(token)?.fingerprint ?? null
}

function cacheRevocation(fingerprint: string, exp: number) {
  revokedTokens.delete(fingerprint)
  if (revokedTokens.size >= 1000) {
    revokedTokens.delete(revokedTokens.keys().next().value!)
  }
  revokedTokens.set(fingerprint, exp)
}

async function withDeadline<T>(operation: () => Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Session revocation deadline exceeded')), milliseconds)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

const readRevocation = cache(async (fingerprint: string, userId: UserId | number): Promise<[string | null, string | null]> => {
  const redis = await getRedis()
  const [revoked, revokedBefore] = await redis.mget(`ht_session:revoked:${fingerprint}`, userRevokedBeforeKey(userId))
  return [revoked ?? null, revokedBefore ?? null]
})

async function reportsFailedRevocation(userId: UserId | number): Promise<boolean> {
  try {
    const { isFeatureEnabled } = await import('@/lib/flags')
    return await isFeatureEnabled(HTPR_11130_AUTH_LIMITS_FLAG, userId)
  } catch (error) {
    console.error('Session revocation flag read failed:', error)
    return true
  }
}

export async function revokeSessionToken(token: string | undefined): Promise<boolean> {
  const verified = verifiedToken(token)
  if (!verified) return true

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await withDeadline(async () => {
        const redis = await getRedis()
        const ttl = Math.ceil(verified.exp - Math.floor(Date.now() / 1000))
        if (ttl <= 0) return
        await redis.set(`ht_session:revoked:${verified.fingerprint}`, '1', 'EX', ttl)
        cacheRevocation(verified.fingerprint, verified.exp)
      }, WRITE_DEADLINE_MS)
      return true
    } catch {
      if (attempt === 1) console.error('Session token revocation failed after retry')
    }
  }

  return !(await reportsFailedRevocation(verified.userId))
}

export async function revokeOtherUserSessions(userId: UserId | number): Promise<boolean> {
  const revokedBefore = Math.floor(Date.now() / 1000)

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await withDeadline(async () => {
        const redis = await getRedis()
        await redis.set(userRevokedBeforeKey(userId), String(revokedBefore), 'EX', SESSION_TTL_SECONDS)
      }, WRITE_DEADLINE_MS)
      return true
    } catch {
      if (attempt === 1) console.error('Ending other sessions failed after retry')
    }
  }

  return false
}

async function deleteBetterAuthSessions(userId: UserId | number, exceptToken: string | undefined): Promise<boolean> {
  try {
    const { isFeatureEnabled } = await import('@/lib/flags')
    if (await isFeatureEnabled(HTPR_11119_END_UNPROVEN_SESSIONS_FLAG, userId)) {
      const { default: prisma } = await import('@/lib/prisma')
      await prisma.betterAuthSession.deleteMany({
        where: { userId, ...(exceptToken ? { token: { not: exceptToken } } : {}) },
      })
    }
    return true
  } catch (error) {
    console.error('Deleting Better Auth sessions failed:', error)
    return false
  }
}

export async function endAllSessionsForUser(
  userId: UserId | number,
  { exceptBetterAuthToken }: { exceptBetterAuthToken?: string } = {},
): Promise<boolean> {
  const legacyEnded = await revokeOtherUserSessions(userId)
  const betterAuthEnded = await deleteBetterAuthSessions(userId, exceptBetterAuthToken)
  return legacyEnded && betterAuthEnded
}

export async function isSessionTokenRevoked(
  token: string | undefined,
  { failClosed }: { failClosed: boolean },
): Promise<boolean> {
  const verified = verifiedToken(token)
  if (!verified) return false

  const cachedExpiry = revokedTokens.get(verified.fingerprint)
  if (cachedExpiry !== undefined) {
    if (cachedExpiry > Math.floor(Date.now() / 1000)) return true
    revokedTokens.delete(verified.fingerprint)
  }

  try {
    const [revoked, revokedBefore] = await withDeadline(
      () => readRevocation(verified.fingerprint, verified.userId),
      READ_DEADLINE_MS,
    )
    if (revokedBefore !== null && verified.issuedAt < Number(revokedBefore)) return true
    if (revoked !== null) {
      cacheRevocation(verified.fingerprint, verified.exp)
      return true
    }
    return false
  } catch {
    return failClosed
  }
}
