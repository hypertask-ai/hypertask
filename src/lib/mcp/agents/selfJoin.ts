import type { Prisma } from '@prisma/client'
import { ownerTeamWhere } from '@/lib/agents/crossTeam'
import type { GuardClient } from '@/lib/db/guardedWrite'
import { isFeatureEnabled } from '@/lib/flags'
import { HTPR_10265_AGENT_SELF_JOIN_FLAG } from '@/lib/flags/definitions/htpr-10265-agent-self-join'
import { HTPR_10287_DEVICE_LOGIN_UNPIN_FLAG } from '@/lib/flags/definitions/htpr-10287-device-login-unpin'
import { HTPR_9625_AGENTS_JOIN_BOARDS_FLAG } from '@/lib/flags/definitions/htpr-9625-agents-join-boards'
import type { AgentId, ProjectId, TeamId, UserId } from "@/lib/ids"

export type AgentSelfJoinDecision = { ok: true } | { ok: false; projectId: ProjectId | number }

const SELF_JOIN_AGENT_SELECT = {
  boardHomeTeamId: true,
  credentialTeamId: true,
  credentialTeamAccessBinding: true,
  devicePairingId: true,
  issuedDevicePairing: { select: { id: true } },
  members: {
    orderBy: { id: 'asc' },
    select: { project: { select: { teamId: true } } },
  },
} as const

export type SelfJoinReads = {
  agent: {
    findFirst(args: {
      where: Prisma.AgentWhereInput
      select: typeof SELF_JOIN_AGENT_SELECT
    }): Promise<{
      boardHomeTeamId: string | null
      credentialTeamId: string | null
      credentialTeamAccessBinding: string | null
      devicePairingId: string | null
      issuedDevicePairing: { id: string } | null
      members: Array<{ project: { teamId: TeamId | string | null } }>
    } | null>
  }
  project: Pick<Prisma.TransactionClient['project'], 'findFirst'>
}

export async function allowAgentSelfJoin(
  tx: GuardClient<SelfJoinReads>,
  userId: UserId | number,
  agentId: AgentId | string,
  projectIds: number[],
): Promise<AgentSelfJoinDecision> {
  const refused = (projectId: ProjectId | number): AgentSelfJoinDecision => ({ ok: false, projectId })
  if (projectIds.length === 0) return refused(0)
  const expanded = await isFeatureEnabled(HTPR_10265_AGENT_SELF_JOIN_FLAG, userId)
  if (!expanded && !(await isFeatureEnabled(HTPR_9625_AGENTS_JOIN_BOARDS_FLAG, userId))) {
    return refused(projectIds[0])
  }

  const agent = await tx.agent.findFirst({
    where: { id: agentId, userId, revokedAt: null, archivedAt: null },
    select: SELF_JOIN_AGENT_SELECT,
  })
  if (!agent) return refused(projectIds[0])
  const deviceUnpinned = await isFeatureEnabled(HTPR_10287_DEVICE_LOGIN_UNPIN_FLAG, userId)
  let unpinnedDeviceAgent = false
  if (deviceUnpinned) unpinnedDeviceAgent = expanded && Boolean(agent.devicePairingId || agent.issuedDevicePairing)
  if (agent.credentialTeamAccessBinding && !agent.credentialTeamId && !unpinnedDeviceAgent) return refused(projectIds[0])

  if (expanded) {
    const pinnedTeamId = unpinnedDeviceAgent ? null : agent.credentialTeamId
    for (const projectId of projectIds) {
      const adminBoard = await tx.project.findFirst({
        where: {
          id: projectId,
          status: 'Normal',
          teamId: pinnedTeamId ?? { not: null },
          team: ownerTeamWhere(userId),
          OR: [
            { ownerId: userId },
            { members: { some: { userId, status: 'Accepted', agentId: null, role: 'Admin' } } },
          ],
        },
        select: { id: true },
      })
      if (!adminBoard) return refused(projectId)
    }
    return { ok: true }
  }

  const homeTeamId = agent.boardHomeTeamId
    ?? agent.credentialTeamId
    ?? agent.members.find((membership) => membership.project.teamId)?.project.teamId
    ?? null
  if (!homeTeamId) return refused(projectIds[0])
  if (agent.credentialTeamId && agent.credentialTeamId !== homeTeamId) return refused(projectIds[0])

  for (const projectId of projectIds) {
    const adminBoard = await tx.project.findFirst({
      where: {
        id: projectId,
        status: 'Normal',
        teamId: homeTeamId,
        OR: [
          { ownerId: userId },
          { members: { some: { userId, status: 'Accepted', agentId: null, role: 'Admin' } } },
        ],
      },
      select: { id: true },
    })
    if (!adminBoard) return refused(projectId)
  }

  return { ok: true }
}
