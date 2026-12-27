import type { AgentId, TeamId, UserId } from '@/lib/ids'
import { RefusalError, ServerError } from '@/lib/api/refusalError'
import prisma from '@/lib/prisma';
import jwt from 'jsonwebtoken';
import { randomUUID, createHash } from 'crypto';
import createLog from '@/utils/controllers/logs/createLog';
import { LogType, Prisma, Status } from '@prisma/client';
import { isOAuthAccessTokenPayload, JWT_LEGACY_OAUTH_AUDIENCE, JWT_OAUTH_AUDIENCE, JWT_OAUTH_ISSUER, oauthClientIdFromPayload, OAUTH_CLIENT_ID_CLAIM, oauthLegacyRevocationJti } from '@/lib/mcp/oauthTokenContract';
import { HTPR_6542_TEAM_SCOPED_MANAGEMENT_KEYS_FLAG, isFeatureEnabled } from '@/lib/flags';
import { agentWithinTeamWhere, getManagementKeyTeam } from '@/lib/mcp/managementKeyTeamScope';
import type { AgentRole, AgentScopes } from '@/lib/mcp/agents/scopes';
import type { AgentTokenTeamScope, McpAuthContext, ValidateMcpAuthOptions } from './types';

const JWT_SECRET = process.env.JWT_SECRET as string
export const JWT_ISSUER = process.env.JWT_ISSUER || 'hypertask'
export const JWT_MCP_AUDIENCE = 'mcp-api'
export const JWT_LEGACY_MCP_AUDIENCE = 'hypertasks-mcp'
const AGENT_TOKEN_GENERATION_CLAIM = 'agentTokenGeneration'
const AGENT_TEAM_ID_CLAIM = 'agentTeamId'
const AGENT_TEAM_ACCESS_BINDING_CLAIM = 'agentTeamAccessBinding'
export const MCP_TOKEN_ISSUED_AT_MS_CLAIM = 'mcpIssuedAtMs'

export const scopedTokenRevocationJti = (userId: UserId | number, jti: string) =>
  `user:${userId}:${jti}`

export function legacyTokenRevocationJti(token: string): string {
  const digest = createHash('sha256')
    .update('hypertask:mcp:legacy-token-revocation\0')
    .update(token)
    .digest('hex')
  return `legacy:${digest}`
}

export function tokenRevocationJtis(
  userId: UserId | number,
  token: string,
  decoded: jwt.JwtPayload
): string[] {
  const jti = decoded.jti || decoded.jwtid
  if (typeof jti === 'string' && jti.length > 0) {
    return [jti, scopedTokenRevocationJti(userId, jti)]
  }
  return [legacyTokenRevocationJti(token)]
}

const mcpConnectionLogThrottle = new Map<number, number>()

const AUTH_LOG_MAX_ENTRIES = 1_000
const AUTH_LOG_REPEAT_MS = 30_000
const boundedJwtLogThrottle = new Map<string, number>()
const boundedConnectionLogThrottle = new Map<number, number>()

function boundedLogValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.slice(0, 200)
  if (value instanceof Error) return { name: value.name.slice(0, 200), message: value.message.slice(0, 200) }
  if (value && typeof value === 'object') {
    if (depth >= 3) return '[omitted]'
    if (Array.isArray(value)) return value.slice(0, 10).map(item => boundedLogValue(item, depth + 1))
    return Object.fromEntries(Object.entries(value).slice(0, 20).map(([key, item]) => [key.slice(0, 200), boundedLogValue(item, depth + 1)]))
  }
  return value
}

export function boundedMcpAuthLog(...args: unknown[]): void {
  const bounded = args.map(value => boundedLogValue(value))
  const key = JSON.stringify(bounded).slice(0, 1000)
  const now = Date.now()
  const previous = boundedJwtLogThrottle.get(key)
  if (previous !== undefined && now - previous < AUTH_LOG_REPEAT_MS) return
  boundedJwtLogThrottle.delete(key)
  if (boundedJwtLogThrottle.size >= AUTH_LOG_MAX_ENTRIES) {
    boundedJwtLogThrottle.delete(boundedJwtLogThrottle.keys().next().value!)
  }
  boundedJwtLogThrottle.set(key, now)
  console.log(...bounded)
}

export function verifyMcpJwtToken(token: string, options: ValidateMcpAuthOptions = {}): jwt.JwtPayload | null {
  const log = options.boundedLogging ? boundedMcpAuthLog : console.log
  if (!JWT_SECRET) {
    log('[MCP Auth] JWT_SECRET not configured')
    return null
  }

  let decodedWithoutVerify: jwt.JwtPayload | null = null
  try {
    decodedWithoutVerify = jwt.decode(token, { complete: false }) as jwt.JwtPayload
    if (decodedWithoutVerify && !options.boundedLogging) {
      log('[MCP Auth] Token decoded (unverified):', {
        userId: decodedWithoutVerify.userId
      })
    }
  } catch (err) {
    log('[MCP Auth] Failed to decode token:', err)
    return null
  }

  if (!decodedWithoutVerify) {
    log('[MCP Auth] Token decode returned null')
    return null
  }

  try {
    let decoded: jwt.JwtPayload

    try {
      decoded = jwt.verify(token, JWT_SECRET, {
        issuer: JWT_ISSUER,
        audience: JWT_MCP_AUDIENCE,
      }) as jwt.JwtPayload
      log('[MCP Auth] JWT verified with current format (mcp-api)')
    } catch (err: unknown) {
      log('[MCP Auth] Current format failed:', (err as { message?: unknown } | null | undefined)?.message)
      try {
        decoded = jwt.verify(token, JWT_SECRET, {
          issuer: 'hypertasks',
          audience: JWT_LEGACY_MCP_AUDIENCE,
        }) as jwt.JwtPayload
        log('[MCP Auth] JWT verified with legacy format (hypertasks-mcp)')
      } catch (err2: unknown) {
        log('[MCP Auth] Legacy format failed:', (err2 as { message?: unknown } | null | undefined)?.message)
        try {
          decoded = jwt.verify(token, JWT_SECRET, {
            issuer: JWT_OAUTH_ISSUER,
            audience: [JWT_OAUTH_AUDIENCE, JWT_LEGACY_OAUTH_AUDIENCE],
          }) as jwt.JwtPayload
          log('[MCP Auth] JWT verified as OAuth access token')
        } catch (errOAuth: unknown) {
          log('[MCP Auth] OAuth format failed:', (errOAuth as { message?: unknown } | null | undefined)?.message)
          if (decodedWithoutVerify.aud !== undefined) {
            log('[MCP Auth] Token has an unsupported audience:', decodedWithoutVerify.aud)
            return null
          }
          try {
            decoded = jwt.verify(token, JWT_SECRET, {
              issuer: ['hypertasks', JWT_ISSUER, JWT_OAUTH_ISSUER],
            }) as jwt.JwtPayload
            log('[MCP Auth] Legacy audience-less JWT verified')
          } catch (err3: unknown) {
            log('[MCP Auth] All verification attempts failed')
            log('[MCP Auth] Signature error details:', (err3 as { message?: unknown } | null | undefined)?.message)
            log('[MCP Auth] JWT_SECRET exists:', !!JWT_SECRET, 'Length:', JWT_SECRET?.length)
            log('[MCP Auth] Token issuer:', decodedWithoutVerify?.iss, 'Expected:', ['hypertasks', JWT_ISSUER])
            log('[MCP Auth] Token audience:', decodedWithoutVerify?.aud, 'Expected:', [JWT_LEGACY_MCP_AUDIENCE, JWT_MCP_AUDIENCE])
            return null
          }
        }
      }
    }

    return decoded
  } catch {
    return null
  }
}

export function hashAgentToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function agentTokenCredentialFields(token: string | null): {
  mcpTokenHash: string | null
  mcpTokenJti: string | null
} {
  if (!token) return { mcpTokenHash: null, mcpTokenJti: null }

  const decoded = jwt.decode(token) as jwt.JwtPayload | null
  const generation = decoded?.jti
  if (typeof generation !== 'string' || generation.length === 0) {
    throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'Agent token has no jti and could never be revoked', forwarded: true })
  }

  return { mcpTokenHash: hashAgentToken(token), mcpTokenJti: generation }
}

export function agentTokenMatchesStored(
  token: string | null | undefined,
  agent: { mcpTokenHash: string | null } | null | undefined
): boolean {
  if (!token || !agent?.mcpTokenHash) return false
  return hashAgentToken(token) === agent.mcpTokenHash
}

export function storedAgentTokenGeneration(
  agent: { mcpTokenJti: string | null } | null | undefined
): string | null {
  const generation = agent?.mcpTokenJti
  return typeof generation === 'string' && generation.length > 0
    ? generation
    : null
}

export function presentedAgentTokenGeneration(decoded: jwt.JwtPayload): string | null {
  const privateGeneration = decoded[AGENT_TOKEN_GENERATION_CLAIM]
  if (typeof privateGeneration === 'string' && privateGeneration.length > 0) {
    return privateGeneration
  }

  const directGeneration = decoded.jti ?? decoded.jwtid
  return typeof directGeneration === 'string' && directGeneration.length > 0
    ? directGeneration
    : null
}

async function timeDbRead<T>(options: ValidateMcpAuthOptions, read: () => PromiseLike<T>): Promise<T> {
  const timings = options.timings
  if (!timings) return read()
  const started = performance.now()
  try {
    return await read()
  } finally {
    timings.dbMs = (timings.dbMs ?? 0) + (performance.now() - started)
  }
}

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === 'rejected') throw result.reason
  return result.value
}

export async function validateJwtToken(token: string, options: ValidateMcpAuthOptions = {}): Promise<McpAuthContext | null> {
  const log = options.boundedLogging ? boundedMcpAuthLog : console.log
  const verifyStarted = performance.now()
  const decoded = verifyMcpJwtToken(token, options)
  if (options.timings) options.timings.jwtMs = performance.now() - verifyStarted
  if (options.failureSnapshot) options.failureSnapshot.verifiedJwt = decoded
  if (!decoded) return null

  const isOAuthAccessToken = isOAuthAccessTokenPayload(decoded)
  const oauthClientId = isOAuthAccessToken
    ? oauthClientIdFromPayload(decoded)
    : undefined

  try {
    const userId: UserId | number | null = decoded.userId && typeof decoded.userId === 'number' ? decoded.userId : null
    const email: string | null = !userId && decoded.sub && typeof decoded.sub === 'string' ? decoded.sub.toLowerCase() : null
    if (!userId && !email) return null

    const userSelect = { id: true, email: true, displayName: true, mcpTokensRevokedAt: true }
    const readOAuthClient = async (clientId: string) => prisma.oAuthClient.findUnique({
      where: { client_id: clientId },
      select: { client_id: true },
    })
    const revocationJtisFor = (ownerId: number) => {
      const jtis = tokenRevocationJtis(ownerId, token, decoded)
      if (isOAuthAccessToken && oauthClientId === undefined) jtis.push(oauthLegacyRevocationJti(ownerId))
      return jtis
    }
    const readRevokedToken = async (ownerId: number) => prisma.revokedToken.findFirst({
      where: {
        user_id: ownerId,
        jti: { in: revocationJtisFor(ownerId) },
      },
    })
    const readAgent = async (ownerId: number, id: string, agentTeamId?: TeamId | string, deviceUnpinEnabled = false) => prisma.agent.findFirst({
      where: {
        id,
        userId: ownerId,
        revokedAt: null,
        ...(agentTeamId
          ? deviceUnpinEnabled
            ? { OR: [agentWithinTeamWhere(agentTeamId), { devicePairingId: { not: null } }, { issuedDevicePairing: { isNot: null } }] }
            : agentWithinTeamWhere(agentTeamId)
          : {}),
      },
      select: {
        id: true,
        displayName: true,
        mcpTokenHash: true,
        mcpTokenJti: true,
        devicePairingId: true,
        issuedDevicePairing: { select: { id: true } },
        runtimeGeneration: true,
        credentialTeamId: true,
        credentialTeamAccessBinding: true,
        permissions: true,
      },
    })

    const rawAgentId = decoded.agentId
    const rawAgentTeamId = decoded[AGENT_TEAM_ID_CLAIM]
    const rawAgentTeamAccessBinding = decoded[AGENT_TEAM_ACCESS_BINDING_CLAIM]
    const hasAgentTeamScope =
      rawAgentTeamId !== undefined || rawAgentTeamAccessBinding !== undefined

    let parallelReads = false
    try {
      if (userId) parallelReads = true
    } catch {}
    const batch = userId && parallelReads
      ? await timeDbRead(options, () => Promise.allSettled([
          (async () => prisma.user.findUnique({ where: { id: userId }, select: userSelect }))(),
          typeof oauthClientId === 'string' ? readOAuthClient(oauthClientId) : null,
          readRevokedToken(userId),
          !hasAgentTeamScope && typeof rawAgentId === 'string' && rawAgentId.trim().length > 0
            ? readAgent(userId, rawAgentId)
            : null,
        ]))
      : null

    const user = batch
      ? settledValue(batch[0])
      : userId
        ? await timeDbRead(options, () => prisma.user.findUnique({ where: { id: userId }, select: userSelect }))
        : email
        ? await timeDbRead(options, () => prisma.user.findFirst({ where: { email }, select: userSelect }))
        : null

    if (options.failureSnapshot) options.failureSnapshot.user = user ?? null
    if (!user) {
      return null
    }

    if (isOAuthAccessToken) {
      if (oauthClientId === null) return null
      if (oauthClientId !== undefined) {
        const client = batch
          ? settledValue(batch[1])
          : await timeDbRead(options, () => readOAuthClient(oauthClientId))
        if (options.failureSnapshot) options.failureSnapshot.oauthClient = client
        if (!client) {
          log('[MCP Auth] OAuth client was removed')
          return null
        }
      }
    }

    const revokedToken = batch
      ? settledValue(batch[2])
      : await timeDbRead(options, () => readRevokedToken(user.id))

    if (options.failureSnapshot) options.failureSnapshot.revokedToken = revokedToken
    if (revokedToken) {
      log('[MCP Auth] Token has been revoked')
      return null
    }

    if (user.mcpTokensRevokedAt) {
      const issuedAtMs = decoded[MCP_TOKEN_ISSUED_AT_MS_CLAIM]
      const tokenIssuedAt =
        typeof issuedAtMs === 'number' && Number.isFinite(issuedAtMs)
          ? new Date(issuedAtMs)
          : decoded.iat
            ? new Date(decoded.iat * 1000)
            : null
      
      if (tokenIssuedAt && tokenIssuedAt < user.mcpTokensRevokedAt) {
        log('[MCP Auth] Token was issued before user revoked all tokens:', {
          tokenIssuedAt: tokenIssuedAt.toISOString(),
          revokedAt: user.mcpTokensRevokedAt.toISOString(),
        })
        return null
      }
    }

    let teamScope: AgentTokenTeamScope | null = null
    let agentId: AgentId | string | null = null
    let agentDisplayName: string | undefined
    let agentRuntimeGeneration: number | null = null
    let agentRole: AgentRole | undefined
    let agentTokenGeneration: string | null = null
    if (Object.hasOwn(decoded, "agentId") && (typeof rawAgentId !== "string" || rawAgentId.trim().length === 0)) {
      return null
    }
    if (
      hasAgentTeamScope &&
      (typeof rawAgentId !== 'string' ||
        rawAgentId.length === 0 ||
        typeof rawAgentTeamId !== 'string' ||
        rawAgentTeamId.length === 0 ||
        typeof rawAgentTeamAccessBinding !== 'string' ||
        rawAgentTeamAccessBinding.length === 0)
    ) {
      return null
    }
    if (typeof rawAgentId === 'string' && rawAgentId.length > 0) {
      const agentTeamId = rawAgentTeamId as string | undefined
      if (agentTeamId) {
        if (
          !(await isFeatureEnabled(
            HTPR_6542_TEAM_SCOPED_MANAGEMENT_KEYS_FLAG,
            user.id
          ))
        ) {
          return null
        }
        const team = await getManagementKeyTeam(user.id, agentTeamId)
        if (!team || team.id !== agentTeamId || team.accessBinding !== rawAgentTeamAccessBinding) {
          return null
        }
        teamScope = { teamId: team.id, accessBinding: team.accessBinding }
      }
      let deviceUnpinEnabled = false
      if (agentTeamId) {
        const { HTPR_10287_DEVICE_LOGIN_UNPIN_FLAG } = await import('@/lib/flags/definitions/htpr-10287-device-login-unpin')
        if (await isFeatureEnabled(HTPR_10287_DEVICE_LOGIN_UNPIN_FLAG, user.id)) deviceUnpinEnabled = true
      }
      const agent = batch && !agentTeamId
        ? settledValue(batch[3])
        : await timeDbRead(options, () => readAgent(user.id, rawAgentId, agentTeamId, deviceUnpinEnabled))
      if (!agent) {
        log('[MCP Auth] Invalid or revoked agent on token:', rawAgentId)
        return null
      }
      if (
        (agent.credentialTeamId ?? null) !== (teamScope?.teamId ?? null) ||
        (agent.credentialTeamAccessBinding ?? null) !== (teamScope?.accessBinding ?? null)
      ) return null
      if (options.failureSnapshot) {
        options.failureSnapshot.agent = { id: agent.id, mcpTokenJti: agent.mcpTokenJti, revokedAt: null }
      }
      const storedGeneration = storedAgentTokenGeneration(agent)
      if (!storedGeneration) {
        log('[MCP Auth] No stored token for agent (revoked):', rawAgentId)
        return null
      }
      if (presentedAgentTokenGeneration(decoded) !== storedGeneration) {
        log('[MCP Auth] Agent token generation does not match \u2014 rotated or revoked')
        return null
      }
      const audiences = Array.isArray(decoded.aud)
        ? decoded.aud
        : decoded.aud
          ? [decoded.aud]
          : []
      const carriesOAuthGeneration =
        typeof decoded[AGENT_TOKEN_GENERATION_CLAIM] === 'string' &&
        audiences.includes(JWT_OAUTH_AUDIENCE)
      if (
        !carriesOAuthGeneration &&
        (!agent.mcpTokenHash || hashAgentToken(token) !== agent.mcpTokenHash)
      ) {
        log('[MCP Auth] Agent token does not match the stored digest')
        return null
      }
      if (agent.devicePairingId) {
        const { acknowledgeDevicePairing } = await import("@/lib/auth/devicePairing");
        await acknowledgeDevicePairing(agent.id, storedGeneration);
      }
      if (deviceUnpinEnabled && teamScope && (agent.devicePairingId || agent.issuedDevicePairing)) teamScope = null
      agentId = agent.id
      agentDisplayName = agent.displayName
      agentRuntimeGeneration = agent.runtimeGeneration
      agentRole = (agent.permissions as AgentScopes | null)?.role ?? 'write'
      agentTokenGeneration = storedGeneration
    }

    const now = Date.now()
    const connectionThrottle = options.boundedLogging ? boundedConnectionLogThrottle : mcpConnectionLogThrottle
    const lastLogged = connectionThrottle.get(user.id)
    if (!lastLogged || now - lastLogged > 30 * 60 * 1000) {
      if (options.boundedLogging && !connectionThrottle.has(user.id) && connectionThrottle.size >= AUTH_LOG_MAX_ENTRIES) {
        connectionThrottle.delete(connectionThrottle.keys().next().value!)
      }
      connectionThrottle.set(user.id, now)
      void createLog({
        log: 'mcp_connected',
        type: LogType.Signup,
        status: Status.Normal,
        LoggedById: user.id,
      }).catch((err) => {
        if (options.boundedLogging) boundedMcpAuthLog('[MCP Auth] Failed to log mcp_connected:', err)
        else console.warn('[MCP Auth] Failed to log mcp_connected:', err)
      })
    }

    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName ?? undefined,
      },
      agentId,
      ...(agentRole ? { agentRole } : {}),
      teamScope,
      ...(agentDisplayName ? { agentDisplayName } : {}),
      agentRuntimeGeneration,
      agentTokenGeneration,
    }
  } catch (error) {
    return null
  }
}

export function createMcpToken(
  userId: UserId | number,
  email: string,
  expiresIn: NonNullable<jwt.SignOptions['expiresIn']> = '30d',
  agentId?: AgentId | string,
  agentTeamScope?: AgentTokenTeamScope
): string {
  if (!JWT_SECRET) {
    throw new ServerError('JWT_SECRET not configured')
  }

  const jti = randomUUID()
  const issuedAt = Date.now()

  const payload: Record<string, unknown> = {
    sub: email,
    userId,
    jti,
    iat: Math.floor(issuedAt / 1000),
    [MCP_TOKEN_ISSUED_AT_MS_CLAIM]: issuedAt,
  }
  if (agentId) payload.agentId = agentId
  if (agentTeamScope) {
    if (!agentId) {
      throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'A team-bound token requires an agent id', forwarded: true })
    }
    if (!agentTeamScope.teamId || !agentTeamScope.accessBinding) {
      throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'A team-bound token requires a complete team scope', forwarded: true })
    }
    payload[AGENT_TEAM_ID_CLAIM] = agentTeamScope.teamId
    payload[AGENT_TEAM_ACCESS_BINDING_CLAIM] = agentTeamScope.accessBinding
  }

  const signOptions: jwt.SignOptions = {
    issuer: JWT_ISSUER,
    audience: JWT_MCP_AUDIENCE,
    ...(agentId ? {} : { expiresIn }),
  }

  return jwt.sign(payload as jwt.JwtPayload, JWT_SECRET, signOptions)
}

const MCP_OAUTH_TOKEN_EXPIRY = 90 * 24 * 60 * 60;

export function createOAuthToken(
  subject: string,
  userId: UserId | number,
  email: string,
  clientId: string,
  expiresIn: number = MCP_OAUTH_TOKEN_EXPIRY,
  agentId?: AgentId | string | null,
  agentTokenJti?: string | null,
  agentTeamScope?: AgentTokenTeamScope
): string {
  if (!JWT_SECRET) {
    throw new ServerError('JWT_SECRET not configured')
  }
  if (!clientId || clientId.length > 64) {
    throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'OAuth tokens require a valid client id', forwarded: true })
  }

  const oauthIssuer = JWT_OAUTH_ISSUER
  const oauthAudience = JWT_OAUTH_AUDIENCE

  const issuedAt = Date.now()
  const payload: Record<string, unknown> = {
    sub: subject,
    userId: userId,
    email: email,
    [OAUTH_CLIENT_ID_CLAIM]: clientId,
    jti: randomUUID(),
    iat: Math.floor(issuedAt / 1000),
    [MCP_TOKEN_ISSUED_AT_MS_CLAIM]: issuedAt,
  }
  if (agentId) {
    if (!agentTokenJti) {
      throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'Agent OAuth tokens require the current agent token jti', forwarded: true })
    }
    payload.agentId = agentId
    payload[AGENT_TOKEN_GENERATION_CLAIM] = agentTokenJti
  }
  if (agentTeamScope) {
    if (!agentId) {
      throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'A team-bound OAuth token requires an agent id', forwarded: true })
    }
    if (!agentTeamScope.teamId || !agentTeamScope.accessBinding) {
      throw new RefusalError({ status: 400, reason: 'invalid_field', message: 'A team-bound OAuth token requires a complete team scope', forwarded: true })
    }
    payload[AGENT_TEAM_ID_CLAIM] = agentTeamScope.teamId
    payload[AGENT_TEAM_ACCESS_BINDING_CLAIM] = agentTeamScope.accessBinding
  }

  return jwt.sign(payload as jwt.JwtPayload, JWT_SECRET, {
    issuer: oauthIssuer,
    audience: oauthAudience,
    ...(agentId ? {} : { expiresIn }),
  } as jwt.SignOptions)
}

export async function revokeTokenByJti(jti: string, userId: UserId | number, expiresAt: Date): Promise<void> {
  try {
    await prisma.revokedToken.upsert({
      where: { jti },
      create: {
        jti,
        user_id: userId,
        revoked_at: new Date(),
        expires_at: expiresAt,
      },
      update: {
        revoked_at: new Date(),
      },
    })
  } catch (error) {
    console.warn('[MCP Auth] Error revoking token:', error)
    throw error
  }
}

export async function claimTokenRotation(
  jti: string,
  userId: UserId | number,
  expiresAt: Date
): Promise<boolean> {
  try {
    await prisma.revokedToken.create({
      data: {
        jti,
        user_id: userId,
        revoked_at: new Date(),
        expires_at: expiresAt,
      },
    })
    return true
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      return false
    }
    throw error
  }
}

export async function revokeOwnedTokenByJti(
  jti: string,
  userId: UserId | number,
  expiresAt: Date
): Promise<void> {
  return revokeTokenByJti(
    scopedTokenRevocationJti(userId, jti),
    userId,
    expiresAt
  )
}

