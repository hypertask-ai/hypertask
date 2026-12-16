import { processAnalyticsIntentSoon } from "@/lib/telemetry/analyticsIntents";
import { enqueueAgentConnection } from "@/lib/telemetry/activationOccurrences";
import { NextRequest, NextResponse } from 'next/server'
import { createHash, randomBytes, randomUUID } from 'crypto'
import type { Prisma } from '@prisma/client'
import jwt from 'jsonwebtoken'
import prisma from '@/lib/prisma'
import { validatePKCE } from '@/lib/oauth/pkce'
import {
  type AgentTokenTeamScope,
  createOAuthToken,
  storedAgentTokenGeneration,
} from '@/lib/mcp/auth'
import {
  HTPR_6542_TEAM_SCOPED_MANAGEMENT_KEYS_FLAG,
  isFeatureEnabled,
} from '@/lib/flags'
import { HTPR_10376_LOCK_AGENT_OAUTH_SCOPE_FLAG } from '@/lib/flags/definitions/htpr-10376-lock-agent-oauth-scope'
import {
  agentWithinTeamWhere,
  getManagementKeyTeam,
} from '@/lib/mcp/managementKeyTeamScope'

class OAuthTokenSigningError extends Error {
  constructor(readonly originalError: unknown) {
    super('Failed to sign OAuth access token')
  }
}

class OAuthAgentGrantError extends Error {}
class OAuthAgentFeatureDisabledError extends Error {}
class OAuthGrantValidationError extends Error {
  constructor(readonly description: string) { super(description) }
}

async function resolveAgentGrantInTx(tx: Prisma.TransactionClient, agentId: string, userId: number): Promise<{ agentTokenJti: string; agentTeamScope?: AgentTokenTeamScope }> {
  const select = { mcpTokenJti: true, credentialTeamId: true, credentialTeamAccessBinding: true } as const
  const agent = await tx.agent.findFirst({ where: { id: agentId, userId, revokedAt: null }, select })
  if (Boolean(agent?.credentialTeamId) !== Boolean(agent?.credentialTeamAccessBinding)) throw new OAuthGrantValidationError('The selected agent has an incomplete team grant.')
  const agentTokenJti = storedAgentTokenGeneration(agent) ?? undefined
  if (!agentTokenJti) throw new OAuthGrantValidationError('The selected agent does not have an active token.')
  if (!agent?.credentialTeamId || !agent.credentialTeamAccessBinding) return { agentTokenJti }
  const agentTeamScope: AgentTokenTeamScope = { teamId: agent.credentialTeamId, accessBinding: agent.credentialTeamAccessBinding }
  if (!(await isFeatureEnabled(HTPR_6542_TEAM_SCOPED_MANAGEMENT_KEYS_FLAG, userId, tx))) throw new OAuthGrantValidationError('Team-scoped agent access is disabled.')
  const scopedAgent = await tx.agent.findFirst({ where: { id: agentId, userId, revokedAt: null, ...agentWithinTeamWhere(agentTeamScope.teamId) }, select })
  const currentTeam = await getManagementKeyTeam(userId, agentTeamScope.teamId, tx)
  if (storedAgentTokenGeneration(scopedAgent) !== agentTokenJti || (scopedAgent?.credentialTeamId ?? undefined) !== agentTeamScope.teamId || (scopedAgent?.credentialTeamAccessBinding ?? undefined) !== agentTeamScope.accessBinding || !currentTeam || currentTeam.accessBinding !== agentTeamScope.accessBinding) {
    throw new OAuthGrantValidationError('The selected agent credential is no longer valid.')
  }
  return { agentTokenJti, agentTeamScope }
}

const MOBILE_REDIRECT_URI = 'hypertask-native://oauth/callback'
const MOBILE_ACCESS_TOKEN_EXPIRY_SECONDS = 60 * 60
const DEFAULT_ACCESS_TOKEN_EXPIRY_SECONDS = 90 * 24 * 60 * 60
const REFRESH_TOKEN_EXPIRY_SECONDS = 90 * 24 * 60 * 60
const SERIALIZABLE_ATTEMPTS = 3

function refreshTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function createRefreshToken(): string {
  return randomBytes(32).toString('base64url')
}

function clientSupportsRefresh(grantTypes: unknown): boolean {
  return Array.isArray(grantTypes) && grantTypes.includes('refresh_token')
}

function accessTokenIdentity(token: string): { jti: string; expiresAt: Date } {
  const decoded = jwt.decode(token)
  if (!decoded || typeof decoded === 'string' || !decoded.jti || !decoded.exp) {
    throw new Error('OAuth access token is missing rotation claims')
  }
  return {
    jti: decoded.jti,
    expiresAt: new Date(decoded.exp * 1000),
  }
}

function tokenResponse(
  accessToken: string,
  expiresIn?: number,
  refreshToken?: string,
) {
  return NextResponse.json(
    {
      access_token: accessToken,
      token_type: 'Bearer',
      ...(expiresIn ? { expires_in: expiresIn } : {}),
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
    },
    {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Pragma': 'no-cache',
      },
    },
  )
}

async function revokeRefreshFamily(
  familyId: string,
  userId: number,
  now: Date,
) {
  for (let attempt = 0; attempt < SERIALIZABLE_ATTEMPTS; attempt += 1) {
    try {
      await prisma.$transaction(async (tx) => {
        const activeSessions = await tx.oAuthRefreshToken.findMany({
          where: { familyId, revokedAt: null },
          select: { accessTokenJti: true, accessTokenExpiresAt: true },
        })
        await tx.oAuthRefreshToken.updateMany({
          where: { familyId, revokedAt: null },
          data: { revokedAt: now },
        })
        for (const session of activeSessions) {
          if (session.accessTokenExpiresAt <= now) continue
          await tx.revokedToken.upsert({
            where: { jti: session.accessTokenJti },
            create: {
              jti: session.accessTokenJti,
              user_id: userId,
              revoked_at: now,
              expires_at: session.accessTokenExpiresAt,
            },
            update: { revoked_at: now },
          })
        }
      }, { isolationLevel: 'Serializable' })
      return
    } catch (error) {
      if (
        (error as { code?: string })?.code !== 'P2034' ||
        attempt === SERIALIZABLE_ATTEMPTS - 1
      ) {
        throw error
      }
    }
  }
}

async function exchangeRefreshToken(formData: FormData) {
  const refreshToken = formData.get('refresh_token')
  const clientId = formData.get('client_id')
  if (typeof refreshToken !== 'string' || !refreshToken || typeof clientId !== 'string' || !clientId) {
    return NextResponse.json(
      { error: 'invalid_request', error_description: 'refresh_token and client_id are required' },
      { status: 400 },
    )
  }
  const client = await prisma.oAuthClient.findUnique({
    where: { client_id: clientId },
    select: { grant_types: true },
  })
  if (!client || !clientSupportsRefresh(client.grant_types)) {
    return NextResponse.json(
      { error: 'unsupported_grant_type', error_description: 'Client is not registered for refresh_token' },
      { status: 400 },
    )
  }

  const stored = await prisma.oAuthRefreshToken.findUnique({
    where: { tokenHash: refreshTokenHash(refreshToken) },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          uid: true,
          mcpTokensRevokedAt: true,
        },
      },
    },
  })
  const now = new Date()
  if (
    !stored ||
    stored.clientId !== clientId ||
    !stored.user.email ||
    stored.firebaseUid !== (stored.user.uid || String(stored.user.id)) ||
    (stored.user.mcpTokensRevokedAt &&
      stored.createdAt <= stored.user.mcpTokensRevokedAt)
  ) {
    return NextResponse.json(
      { error: 'invalid_grant', error_description: 'Refresh token is invalid or expired' },
      { status: 400 },
    )
  }
  if (stored.revokedAt) {
    if (stored.replacedByHash) {
      await revokeRefreshFamily(stored.familyId, stored.user.id, now)
    }
    return NextResponse.json(
      { error: 'invalid_grant', error_description: 'Refresh token is invalid or expired' },
      { status: 400 },
    )
  }
  if (stored.expiresAt <= now) {
    return NextResponse.json(
      { error: 'invalid_grant', error_description: 'Refresh token is invalid or expired' },
      { status: 400 },
    )
  }

  const nextAccessToken = createOAuthToken(
    stored.firebaseUid,
    stored.user.id,
    stored.user.email,
    stored.clientId,
    MOBILE_ACCESS_TOKEN_EXPIRY_SECONDS,
  )
  const nextAccessIdentity = accessTokenIdentity(nextAccessToken)
  const nextRefreshToken = createRefreshToken()
  const nextRefreshHash = refreshTokenHash(nextRefreshToken)
  const nextRefreshExpiry = new Date(now.getTime() + REFRESH_TOKEN_EXPIRY_SECONDS * 1000)

  let rotated = false
  for (let attempt = 0; attempt < SERIALIZABLE_ATTEMPTS; attempt += 1) {
    try {
      rotated = await prisma.$transaction(async (tx) => {
        const clients = await tx.$queryRaw<Array<{ client_id: string }>>`
          SELECT "client_id"
          FROM "OAuthClient"
          WHERE "client_id" = ${stored.clientId}
          FOR UPDATE
        `
        if (clients.length !== 1) return false

        const currentUser = await tx.user.findUnique({
          where: { id: stored.user.id },
          select: { mcpTokensRevokedAt: true },
        })
        if (
          !currentUser ||
          (currentUser.mcpTokensRevokedAt &&
            stored.createdAt <= currentUser.mcpTokensRevokedAt)
        ) {
          return false
        }

        const consumed = await tx.oAuthRefreshToken.updateMany({
          where: {
            id: stored.id,
            clientId,
            revokedAt: null,
            expiresAt: { gt: now },
          },
          data: { revokedAt: now, replacedByHash: nextRefreshHash },
        })
        if (consumed.count !== 1) return false

        await tx.oAuthRefreshToken.create({
          data: {
            tokenHash: nextRefreshHash,
            familyId: stored.familyId,
            clientId,
            userId: stored.user.id,
            firebaseUid: stored.firebaseUid,
            accessTokenJti: nextAccessIdentity.jti,
            accessTokenExpiresAt: nextAccessIdentity.expiresAt,
            expiresAt: nextRefreshExpiry,
          },
        })
        if (stored.accessTokenExpiresAt > now) {
          await tx.revokedToken.upsert({
            where: { jti: stored.accessTokenJti },
            create: {
              jti: stored.accessTokenJti,
              user_id: stored.user.id,
              revoked_at: now,
              expires_at: stored.accessTokenExpiresAt,
            },
            update: { revoked_at: now },
          })
        }
        return true
      }, { isolationLevel: 'Serializable' })
      break
    } catch (error) {
      if (
        (error as { code?: string })?.code !== 'P2034' ||
        attempt === SERIALIZABLE_ATTEMPTS - 1
      ) {
        throw error
      }
    }
  }

  if (!rotated) {
    const current = await prisma.oAuthRefreshToken.findUnique({
      where: { tokenHash: refreshTokenHash(refreshToken) },
      select: { revokedAt: true, replacedByHash: true },
    })
    if (current?.revokedAt && current.replacedByHash) {
      await revokeRefreshFamily(stored.familyId, stored.user.id, now)
    }
    return NextResponse.json(
      { error: 'invalid_grant', error_description: 'Refresh token is invalid or expired' },
      { status: 400 },
    )
  }
  return tokenResponse(
    nextAccessToken,
    MOBILE_ACCESS_TOKEN_EXPIRY_SECONDS,
    nextRefreshToken,
  )
}

export async function POST(request: NextRequest) {
  try {
    const formData = await request.formData()
    const grantType = formData.get('grant_type')
    const code = formData.get('code')
    const redirectUri = formData.get('redirect_uri')
    const clientId = formData.get('client_id')
    const codeVerifier = formData.get('code_verifier')

    if (grantType === 'refresh_token') {
      return await exchangeRefreshToken(formData)
    }

    if (grantType !== 'authorization_code') {
      return NextResponse.json(
        { error: 'unsupported_grant_type', error_description: 'grant_type must be "authorization_code"' },
        { status: 400 }
      )
    }

    if (!code || !redirectUri || !clientId || !codeVerifier) {
      return NextResponse.json(
        { error: 'invalid_request', error_description: 'Missing required parameters' },
        { status: 400 }
      )
    }

    const authCode = await prisma.oAuthAuthorizationCode.findUnique({
      where: { code: code as string },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            uid: true
          }
        }
      }
    })

    if (!authCode) {
      return NextResponse.json(
        { error: 'invalid_grant', error_description: 'Invalid authorization code' },
        { status: 400 }
      )
    }

    if (authCode.expires_at < new Date()) {
      return NextResponse.json(
        { error: 'invalid_grant', error_description: 'Authorization code has expired' },
        { status: 400 }
      )
    }

    if (authCode.used && !authCode.devicePairingId) {
      return NextResponse.json(
        { error: 'invalid_grant', error_description: 'Authorization code has already been used' },
        { status: 400 }
      )
    }

    if (authCode.client_id !== clientId) {
      return NextResponse.json(
        { error: 'invalid_client', error_description: 'Invalid client_id' },
        { status: 400 }
      )
    }

    const client = await prisma.oAuthClient.findUnique({
      where: { client_id: clientId }
    })

    if (!client) {
      return NextResponse.json(
        { error: 'invalid_client', error_description: 'Client not found' },
        { status: 400 }
      )
    }

    if (authCode.redirect_uri !== redirectUri) {
      return NextResponse.json(
        { error: 'invalid_grant', error_description: 'redirect_uri does not match' },
        { status: 400 }
      )
    }

    if (!validatePKCE(codeVerifier as string, authCode.code_challenge)) {
      return NextResponse.json(
        { error: 'invalid_grant', error_description: 'Invalid code_verifier' },
        { status: 400 }
      )
    }

    if (await isFeatureEnabled(HTPR_10376_LOCK_AGENT_OAUTH_SCOPE_FLAG, authCode.user.id)) {
      if (!authCode.user.email) return NextResponse.json({ error: 'server_error', error_description: 'User data incomplete' }, { status: 500 })
      if (authCode.firebase_uid !== (authCode.user.uid || String(authCode.user.id))) return NextResponse.json({ error: 'invalid_grant', error_description: 'Authorization code identity does not match' }, { status: 400 })
      const userEmail = authCode.user.email
      if (authCode.devicePairingId && authCode.used) {
        const pairedAgentId = authCode.agent_id ?? undefined
        const pairedAgent = pairedAgentId ? await prisma.agent.findFirst({ where: { id: pairedAgentId, userId: authCode.user.id, revokedAt: null }, select: { mcpTokenJti: true, credentialTeamId: true, credentialTeamAccessBinding: true } }) : null
        if (Boolean(pairedAgent?.credentialTeamId) !== Boolean(pairedAgent?.credentialTeamAccessBinding)) return NextResponse.json({ error: 'invalid_grant', error_description: 'The selected agent has an incomplete team grant.' }, { status: 400 })
        const pairedTokenJti = storedAgentTokenGeneration(pairedAgent) ?? undefined
        if (!pairedAgentId || !pairedTokenJti) return NextResponse.json({ error: 'invalid_grant', error_description: 'Invalid paired agent' }, { status: 400 })
        try {
          const { replayDeviceOAuthCredential } = await import('@/lib/auth/devicePairingOAuth')
          return tokenResponse(await replayDeviceOAuthCredential(authCode, pairedTokenJti))
        } catch {
          return NextResponse.json({ error: 'invalid_grant', error_description: 'Device pairing expired, stopped or already completed' }, { status: 400 })
        }
      }
      let lockedSession: { accessToken: string; expiresIn?: number; refreshToken?: string; analyticsKey?: string | null } | null = null
      try {
        for (let attempt = 0; attempt < SERIALIZABLE_ATTEMPTS; attempt += 1) {
          try {
            lockedSession = await prisma.$transaction(async (tx) => {
              await tx.$queryRaw<Array<{ client_id: string }>>`SELECT "client_id" FROM "OAuthClient" WHERE "client_id" = ${authCode.client_id} FOR UPDATE`
              const lockedRows = await tx.$queryRaw<Array<{ agent_id: string | null; used: boolean; expires_at: Date; devicePairingId: string | null }>>`SELECT "agent_id", "used", "expires_at", "devicePairingId" FROM "OAuthAuthorizationCode" WHERE "code" = ${code as string} FOR UPDATE`
              const lockedCode = lockedRows[0]
              if (!lockedCode || lockedCode.used) return null
              const lockedExpiresAt = lockedCode.expires_at instanceof Date ? lockedCode.expires_at : new Date(lockedCode.expires_at)
              if (lockedExpiresAt <= new Date()) throw new OAuthGrantValidationError('Authorization code has expired')
              const lockedAgentId = lockedCode.agent_id ?? undefined
              if (lockedCode.devicePairingId && !lockedAgentId) throw new OAuthGrantValidationError('Invalid paired agent')
              const agentGrant = lockedAgentId ? await resolveAgentGrantInTx(tx, lockedAgentId, authCode.user.id) : undefined
              const consumed = await tx.oAuthAuthorizationCode.updateMany({ where: { code: code as string, used: false }, data: { used: true } })
              if (consumed.count !== 1) return null
              await tx.oAuthClient.updateMany({ where: { client_id: authCode.client_id, owner_id: null }, data: { owner_id: authCode.user.id } })
              const isRefreshCapableMobile = authCode.redirect_uri === MOBILE_REDIRECT_URI && !lockedAgentId && clientSupportsRefresh(client.grant_types)
              const accessTokenExpirySeconds = isRefreshCapableMobile ? MOBILE_ACCESS_TOKEN_EXPIRY_SECONDS : DEFAULT_ACCESS_TOKEN_EXPIRY_SECONDS
              try {
                const accessToken = createOAuthToken(authCode.firebase_uid, authCode.user.id, userEmail, authCode.client_id, accessTokenExpirySeconds, lockedAgentId, agentGrant?.agentTokenJti, agentGrant?.agentTeamScope)
                if (lockedCode.devicePairingId) {
                  if (!agentGrant?.agentTokenJti) throw new OAuthAgentGrantError()
                  const { deliverDeviceOAuthCredential } = await import('@/lib/auth/devicePairingOAuth')
                  await deliverDeviceOAuthCredential(tx, { ...authCode, agent_id: lockedAgentId ?? null }, agentGrant.agentTokenJti, accessToken)
                }
                if (!isRefreshCapableMobile) {
                  const analyticsKey = authCode.redirect_uri !== MOBILE_REDIRECT_URI ? await enqueueAgentConnection(tx, authCode.user.id, accessToken, "mcp", client.client_name) : null
                  return { accessToken, expiresIn: lockedAgentId ? undefined : accessTokenExpirySeconds, analyticsKey }
                }
                const accessIdentity = accessTokenIdentity(accessToken)
                const refreshToken = createRefreshToken()
                await tx.oAuthRefreshToken.create({ data: { tokenHash: refreshTokenHash(refreshToken), familyId: randomUUID(), clientId: authCode.client_id, userId: authCode.user.id, firebaseUid: authCode.firebase_uid, accessTokenJti: accessIdentity.jti, accessTokenExpiresAt: accessIdentity.expiresAt, expiresAt: new Date(Date.now() + REFRESH_TOKEN_EXPIRY_SECONDS * 1000) } })
                return { accessToken, expiresIn: accessTokenExpirySeconds, refreshToken }
              } catch (error) { throw new OAuthTokenSigningError(error) }
            }, { isolationLevel: 'Serializable' })
            break
          } catch (error) {
            if ((error as { code?: string })?.code === 'P2034' && attempt < SERIALIZABLE_ATTEMPTS - 1) continue
            throw error
          }
        }
        if (!lockedSession) return NextResponse.json({ error: 'invalid_grant', error_description: 'Authorization code has already been used' }, { status: 400 })
      } catch (error) {
        if (error instanceof OAuthGrantValidationError) return NextResponse.json({ error: 'invalid_grant', error_description: error.description }, { status: 400 })
        if (authCode.devicePairingId) return NextResponse.json({ error: 'invalid_grant', error_description: 'Device pairing expired, stopped or already completed' }, { status: 400 })
        if (error instanceof OAuthTokenSigningError) throw error.originalError
        console.error('Error marking authorization code as used:', error)
        return NextResponse.json({ error: 'server_error', error_description: 'Failed to process authorization code' }, { status: 500 })
      }
      if (lockedSession.analyticsKey) processAnalyticsIntentSoon(lockedSession.analyticsKey)
      return tokenResponse(lockedSession.accessToken, lockedSession.expiresIn, lockedSession.refreshToken)
    }

    const agentId = authCode.agent_id ?? undefined
    let agentTokenJti: string | undefined
    let agentTeamScope: AgentTokenTeamScope | undefined
    if (agentId) {
      const agent = await prisma.agent.findFirst({
        where: {
          id: agentId,
          userId: authCode.user.id,
          revokedAt: null,
        },
        select: {
          mcpTokenJti: true,
          credentialTeamId: true,
          credentialTeamAccessBinding: true,
        },
      })
      agentTokenJti = storedAgentTokenGeneration(agent) ?? undefined
      if (
        Boolean(agent?.credentialTeamId) !==
        Boolean(agent?.credentialTeamAccessBinding)
      ) {
        return NextResponse.json(
          {
            error: 'invalid_grant',
            error_description: 'The selected agent has an incomplete team grant.',
          },
          { status: 400 }
        )
      }
      if (agent?.credentialTeamId && agent.credentialTeamAccessBinding) {
        agentTeamScope = {
          teamId: agent.credentialTeamId,
          accessBinding: agent.credentialTeamAccessBinding,
        }
      }

      if (!agentTokenJti) {
        return NextResponse.json(
          {
            error: 'invalid_grant',
            error_description: 'The selected agent does not have an active token.',
          },
          { status: 400 }
        )
      }
    }

    if (!authCode.user.email) {
      return NextResponse.json(
        { error: 'server_error', error_description: 'User data incomplete' },
        { status: 500 }
      )
    }

    if (authCode.firebase_uid !== (authCode.user.uid || String(authCode.user.id))) {
      return NextResponse.json(
        { error: 'invalid_grant', error_description: 'Authorization code identity does not match' },
        { status: 400 }
      )
    }

    if (authCode.devicePairingId && (!agentId || !agentTokenJti)) {
      return NextResponse.json({ error: 'invalid_grant', error_description: 'Invalid paired agent' }, { status: 400 });
    }

    const isRefreshCapableMobile =
      authCode.redirect_uri === MOBILE_REDIRECT_URI &&
      !agentId &&
      clientSupportsRefresh(client.grant_types)
    const accessTokenExpirySeconds = isRefreshCapableMobile
      ? MOBILE_ACCESS_TOKEN_EXPIRY_SECONDS
      : DEFAULT_ACCESS_TOKEN_EXPIRY_SECONDS
    let session: { accessToken: string; refreshToken?: string; analyticsKey?: string | null } | null = null

    try {
      if (authCode.devicePairingId && authCode.used && agentTokenJti) {
        const { replayDeviceOAuthCredential } = await import('@/lib/auth/devicePairingOAuth');
        return tokenResponse(await replayDeviceOAuthCredential(authCode, agentTokenJti));
      }
      for (let attempt = 0; attempt < SERIALIZABLE_ATTEMPTS; attempt += 1) {
        try {
          session = await prisma.$transaction(async (tx) => {
            await tx.$queryRaw<Array<{ client_id: string }>>`
              SELECT "client_id"
              FROM "OAuthClient"
              WHERE "client_id" = ${authCode.client_id}
              FOR UPDATE
            `

            if (agentId) {
              if (
                agentTeamScope &&
                !(await isFeatureEnabled(
                  HTPR_6542_TEAM_SCOPED_MANAGEMENT_KEYS_FLAG,
                  authCode.user.id,
                  tx
                ))
              ) {
                throw new OAuthAgentFeatureDisabledError()
              }

              const currentAgent = await tx.agent.findFirst({
                where: {
                  id: agentId,
                  userId: authCode.user.id,
                  revokedAt: null,
                  ...(agentTeamScope
                    ? agentWithinTeamWhere(agentTeamScope.teamId)
                    : {}),
                },
                select: {
                  mcpTokenJti: true,
                  credentialTeamId: true,
                  credentialTeamAccessBinding: true,
                },
              })
              const currentTeam = agentTeamScope
                ? await getManagementKeyTeam(
                    authCode.user.id,
                    agentTeamScope.teamId,
                    tx
                  )
                : null
              if (
                storedAgentTokenGeneration(currentAgent) !== agentTokenJti ||
                (currentAgent?.credentialTeamId ?? undefined) !==
                  agentTeamScope?.teamId ||
                (currentAgent?.credentialTeamAccessBinding ?? undefined) !==
                  agentTeamScope?.accessBinding ||
                (agentTeamScope &&
                  (!currentTeam ||
                    currentTeam.accessBinding !== agentTeamScope.accessBinding))
              ) {
                throw new OAuthAgentGrantError()
              }
            }

            const consumed = await tx.oAuthAuthorizationCode.updateMany({
              where: { code: code as string, used: false },
              data: { used: true }
            })
            if (consumed.count !== 1) return null

            await tx.oAuthClient.updateMany({
              where: { client_id: authCode.client_id, owner_id: null },
              data: { owner_id: authCode.user.id },
            })

            try {
              const accessToken = createOAuthToken(
                authCode.firebase_uid,
                authCode.user.id,
                authCode.user.email,
                authCode.client_id,
                accessTokenExpirySeconds,
                agentId,
                agentTokenJti,
                agentTeamScope
              )
              if (authCode.devicePairingId) {
                if (!agentTokenJti) throw new OAuthAgentGrantError();
                const { deliverDeviceOAuthCredential } = await import('@/lib/auth/devicePairingOAuth');
                await deliverDeviceOAuthCredential(tx, authCode, agentTokenJti, accessToken);
              }
              if (!isRefreshCapableMobile) {
                const analyticsKey = authCode.redirect_uri !== MOBILE_REDIRECT_URI
                  ? await enqueueAgentConnection(tx, authCode.user.id, accessToken, "mcp", client.client_name) : null
                return { accessToken, analyticsKey }
              }

              const accessIdentity = accessTokenIdentity(accessToken)
              const refreshToken = createRefreshToken()
              await tx.oAuthRefreshToken.create({
                data: {
                  tokenHash: refreshTokenHash(refreshToken),
                  familyId: randomUUID(),
                  clientId: authCode.client_id,
                  userId: authCode.user.id,
                  firebaseUid: authCode.firebase_uid,
                  accessTokenJti: accessIdentity.jti,
                  accessTokenExpiresAt: accessIdentity.expiresAt,
                  expiresAt: new Date(Date.now() + REFRESH_TOKEN_EXPIRY_SECONDS * 1000),
                },
              })
              return { accessToken, refreshToken }
            } catch (error) {
              throw new OAuthTokenSigningError(error)
            }
          }, { isolationLevel: 'Serializable' })
          break
        } catch (error) {
          if (
            (error as { code?: string })?.code === 'P2034' &&
            attempt < SERIALIZABLE_ATTEMPTS - 1
          ) {
            continue
          }
          throw error
        }
      }

      if (!session) {
        return NextResponse.json(
          { error: 'invalid_grant', error_description: 'Authorization code has already been used' },
          { status: 400 }
        )
      }
    } catch (error) {
      if (authCode.devicePairingId) {
        return NextResponse.json({ error: 'invalid_grant', error_description: 'Device pairing expired, stopped or already completed' }, { status: 400 });
      }
      if (error instanceof OAuthTokenSigningError) throw error.originalError
      if (error instanceof OAuthAgentFeatureDisabledError) {
        return NextResponse.json(
          {
            error: 'invalid_grant',
            error_description: 'Team-scoped agent access is disabled.',
          },
          { status: 400 }
        )
      }
      if (error instanceof OAuthAgentGrantError) {
        return NextResponse.json(
          {
            error: 'invalid_grant',
            error_description: 'The selected agent credential is no longer valid.',
          },
          { status: 400 }
        )
      }

      console.error('Error marking authorization code as used:', error)
      return NextResponse.json(
        { error: 'server_error', error_description: 'Failed to process authorization code' },
        { status: 500 }
      )
    }

    if (session.analyticsKey) processAnalyticsIntentSoon(session.analyticsKey)
    return tokenResponse(
      session.accessToken,
      agentId ? undefined : accessTokenExpirySeconds,
      session.refreshToken,
    )
  } catch (error) {
    console.error('Error in OAuth token endpoint:', error)
    return NextResponse.json(
      { error: 'server_error', error_description: 'Internal server error' },
      { status: 500 }
    )
  }
}
