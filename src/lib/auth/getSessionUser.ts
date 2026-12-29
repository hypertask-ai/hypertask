import prisma from '@/lib/prisma'
import { resolveAgentTeamScope } from '@/lib/auth/agentTeamScope'
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types'
import { prepareAgentScope } from "@/lib/auth/agentScope";
import { parseCookies } from 'better-auth/cookies'

import { SESSION_COOKIE, verifySession } from '@/lib/auth/session'
import { isSessionTokenRevoked } from '@/lib/auth/sessionRevocation'
import type { UserId, AgentId } from '@/lib/ids';

export type SessionUser = { teamScope: AgentTokenTeamScope | null; agentTokenGeneration?: string | null } & (
  | { userId: UserId; agentId?: AgentId; source: 'better-auth' }
  | { userId: UserId; agentId?: AgentId; source: 'legacy'; needsBridge: true }
  | { userId: UserId; agentId?: never; source: 'cli-bearer' })

export async function getSessionUser(headers: Headers): Promise<SessionUser | null> {
  const session = await readSessionUser(headers);
  if (session) await prepareAgentScope(session.userId, session.agentId);
  return session;
}

async function readSessionUser(headers: Headers): Promise<SessionUser | null> {
  const cookieHeader = headers.get('cookie')
  const token = cookieHeader
    ? parseCookies(cookieHeader).get(SESSION_COOKIE)
    : undefined
  const legacySession = verifySession(token)
  if (legacySession && await isSessionTokenRevoked(token, { failClosed: false })) {
    return null
  }

  if (legacySession?.agentId) {
    try {
      const agent = await prisma.agent.findFirst({
        where: { id: legacySession.agentId, userId: legacySession.id, revokedAt: null },
        select: { credentialTeamId: true, credentialTeamAccessBinding: true, mcpTokenJti: true },
      })
      if (!agent) return null
      if (legacySession.agentTokenGeneration != null && legacySession.agentTokenGeneration !== agent.mcpTokenJti) return null
      const teamScope = await resolveAgentTeamScope(legacySession.id, agent)
      if (legacySession.teamScope != null &&
        (teamScope?.teamId !== legacySession.teamScope.teamId || teamScope.accessBinding !== legacySession.teamScope.accessBinding)) return null
      return { userId: legacySession.id as UserId, agentId: legacySession.agentId as AgentId, teamScope, agentTokenGeneration: agent.mcpTokenJti, source: 'legacy', needsBridge: true }
    } catch {
      return null
    }
  }
  if (process.env.AUTH_LEGACY_FAST_PATH === '1' && legacySession) {
    return { teamScope: null, userId: legacySession.id as UserId, ...(legacySession.agentId ? { agentId: legacySession.agentId as AgentId } : {}), source: 'legacy', needsBridge: true }
  }

  if (process.env.BETTER_AUTH_ENABLED === '1') {
    let session: Awaited<ReturnType<typeof import('@/lib/auth/betterAuth').auth.api.getSession>> | null
    try {
      const { auth } = await import('@/lib/auth/betterAuth')
      session = await auth.api.getSession({ headers })
    } catch {
      session = null
    }
    if (session && session.user && typeof session.user === 'object') {
      const userId = Number(session.user.id) as UserId
      if (Number.isFinite(userId)) {
        if (legacySession && legacySession.id !== userId) {
          return { teamScope: null, userId: legacySession.id as UserId, source: 'legacy', needsBridge: true }
        }
        return { userId, teamScope: null, source: 'better-auth' }
      }
    }
  }

  if (!legacySession) {
    if (!headers.get('authorization')?.startsWith('Bearer ')) return null
    const { getDesktopCliTokenUser } = await import('@/lib/auth/desktopCliTokenUser')
    return getDesktopCliTokenUser(headers, 'shared-session')
  }

  return {
    userId: legacySession.id as UserId,
    teamScope: null,
    source: 'legacy',
    needsBridge: true,
  }
}
