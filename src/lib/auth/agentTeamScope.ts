import prisma from '@/lib/prisma'
import { getManagementKeyTeam } from '@/lib/mcp/managementKeyTeamScope'
import type { AgentTokenTeamScope } from '@/lib/mcp/auth/types'
import type { UserId, TeamId } from '@/lib/ids'

export class AgentTeamGrantError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AgentTeamGrantError'
  }
}

export async function resolveAgentTeamScope(
  userId: UserId | number,
  agent: { credentialTeamId: TeamId | string | null; credentialTeamAccessBinding: string | null },
): Promise<AgentTokenTeamScope | null> {
  const { credentialTeamId: teamId, credentialTeamAccessBinding: accessBinding } = agent
  if (teamId === null && accessBinding === null) return null
  if (typeof teamId !== 'string' || !teamId.trim() || typeof accessBinding !== 'string' || !accessBinding.trim()) {
    throw new AgentTeamGrantError('Invalid agent credential team binding')
  }
  const team = await getManagementKeyTeam(userId, teamId, prisma)
  if (!team || team.id !== teamId || team.accessBinding !== accessBinding) {
    throw new AgentTeamGrantError('Agent credential team grant is no longer valid')
  }
  return { teamId, accessBinding }
}
