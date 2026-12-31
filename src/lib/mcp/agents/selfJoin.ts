import type { Prisma } from '@prisma/client'
import { ownerTeamWhere } from '@/lib/agents/crossTeam'
import type { GuardClient } from '@/lib/db/guardedWrite'
import { isFeatureEnabled } from '@/lib/flags'
import { HTPR_10265_AGENT_SELF_JOIN_FLAG } from '@/lib/flags/definitions/htpr-10265-agent-self-join'
import { HTPR_9625_AGENTS_JOIN_BOARDS_FLAG } from '@/lib/flags/definitions/htpr-9625-agents-join-boards'
import type { AgentId, ProjectId, TeamId, UserId } from "@/lib/ids"

export type AgentSelfJoinDecision = { ok: true } | { ok: false; projectId: ProjectId }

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
      relationLoadStrategy?: 'join'
    }): Promise<{
      boardHomeTeamId: string | null
      credentialTeamId: string | null
      credentialTeamAccessBinding: string | null
      devicePairingId: string | null
      issuedDevicePairing: { id: string } | null
      members: Array<{ project: { teamId: TeamId | null } }>
    } | null>
  }
  project: {
    findFirst: Prisma.TransactionClient['project']['findFirst']
    findMany?: Prisma.TransactionClient['project']['findMany']
  }
}

async function findMissingAdminBoard(
  tx: GuardClient<SelfJoinReads>,
  projectIds: ProjectId[],
  boardWhere: Prisma.ProjectWhereInput,
): Promise<ProjectId | null> {
  if (projectIds.length > 1 && typeof tx.project.findMany === 'function') {
    const rows = await tx.project.findMany({
      where: { ...boardWhere, id: { in: [...new Set(projectIds)] } },
      select: { id: true },
    })
    const allowed = new Set<number>(rows.map((row) => row.id))
    return projectIds.find((projectId) => !allowed.has(projectId)) ?? null
  }
  for (const projectId of projectIds) {
    const adminBoard = await tx.project.findFirst({
      where: { ...boardWhere, id: projectId },
      select: { id: true },
    })
    if (!adminBoard) return projectId
  }
  return null
}

export async function allowAgentSelfJoin(
  tx: GuardClient<SelfJoinReads>,
  userId: UserId,
  agentId: AgentId,
  projectIds: ProjectId[],
): Promise<AgentSelfJoinDecision> {
  const refused = (projectId: ProjectId): AgentSelfJoinDecision => ({ ok: false, projectId })
  if (projectIds.length === 0) return refused(0 as ProjectId)
  const [expanded, joinEnabled] = await Promise.all([
    isFeatureEnabled(HTPR_10265_AGENT_SELF_JOIN_FLAG, userId),
    isFeatureEnabled(HTPR_9625_AGENTS_JOIN_BOARDS_FLAG, userId),
  ])
  if (!expanded && !joinEnabled) return refused(projectIds[0])

  const agent = await tx.agent.findFirst({
    where: { id: agentId, userId, revokedAt: null, archivedAt: null },
    select: SELF_JOIN_AGENT_SELECT,
    relationLoadStrategy: 'join',
  })
  if (!agent) return refused(projectIds[0])
  let unpinnedDeviceAgent = false
  unpinnedDeviceAgent = expanded && Boolean(agent.devicePairingId || agent.issuedDevicePairing)
  if (agent.credentialTeamAccessBinding && !agent.credentialTeamId && !unpinnedDeviceAgent) return refused(projectIds[0])

  if (expanded) {
    const pinnedTeamId = unpinnedDeviceAgent ? null : agent.credentialTeamId
    const missing = await findMissingAdminBoard(tx, projectIds, {
      status: 'Normal',
      teamId: pinnedTeamId ?? { not: null },
      team: ownerTeamWhere(userId as UserId),
      OR: [
        { ownerId: userId },
        { members: { some: { userId, status: 'Accepted', agentId: null, role: 'Admin' } } },
      ],
    })
    return missing === null ? { ok: true } : refused(missing)
  }

  const homeTeamId = agent.boardHomeTeamId
    ?? agent.credentialTeamId
    ?? agent.members.find((membership) => membership.project.teamId)?.project.teamId
    ?? null
  if (!homeTeamId) return refused(projectIds[0])
  if (agent.credentialTeamId && agent.credentialTeamId !== homeTeamId) return refused(projectIds[0])

  const missing = await findMissingAdminBoard(tx, projectIds, {
    status: 'Normal',
    teamId: homeTeamId,
    OR: [
      { ownerId: userId },
      { members: { some: { userId, status: 'Accepted', agentId: null, role: 'Admin' } } },
    ],
  })
  return missing === null ? { ok: true } : refused(missing)
}
