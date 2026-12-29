import type { AgentId, ProjectId, UserId } from '@/lib/ids'
import { RefusalError } from '@/lib/api/refusal'
import { crossTeamRequestFence } from "@/lib/auth/crossTeamContext"
import { agentScopeEnforced, recordAgentBoardScopeMiss } from '@/lib/auth/agentScope'
import type { McpAuthContext } from '@/lib/mcp/auth'
import { requireRole } from '@/lib/mcp/agents/scopes'
import { NextResponse } from 'next/server'

const forbidden = (error: string) =>
  NextResponse.json({ success: false, error, code: 'forbidden' }, { status: 403 })

export function selfBoardAccessRefusal(projectId: ProjectId, agentId: AgentId) {
  return `Ask a member of board ${projectId} to run: hypertask project invite ${projectId} --user ${agentId}`
}

function unnamedBoardAccessRefusal(agentId: AgentId) {
  return `Ask a member of the board to run: hypertask project invite <board> --user ${agentId}`
}

export async function checkAgentBoardDelegation(
  ctx: McpAuthContext,
  targetAgentId: AgentId,
  change: { addProjectIds?: ProjectId[]; removeProjectIds?: ProjectId[]; projectId?: ProjectId } = {},
): Promise<NextResponse | null> {
  const actingAgentId = ctx.agentId as AgentId | null
  if (!actingAgentId) return null

  if (targetAgentId === actingAgentId) {
    const projectId = change.projectId ?? change.addProjectIds?.[0] ?? change.removeProjectIds?.[0]
    return forbidden(projectId == null
      ? unnamedBoardAccessRefusal(actingAgentId)
      : selfBoardAccessRefusal(projectId, actingAgentId))
  }

  const roleError = await requireRole(ctx, 'admin')
  if (roleError) return roleError

  return null
}

type AgentBoardScopeMember = {
  findMany(args: {
    where: { agentId: AgentId; projectId: { in: number[] }; status?: 'Accepted'; agent?: { userId: UserId; revokedAt: null }; project?: import("@prisma/client").Prisma.ProjectWhereInput }
    select: { projectId: true }
  }): Promise<Array<Pick<import("@prisma/client").Member, "projectId">>>
}

export async function getAgentBoardScope(
  member: AgentBoardScopeMember,
  actingAgentId: AgentId,
  userId: UserId,
  projectIds: number[]
): Promise<Set<number>> {
  const rows = await member.findMany({
    where: {
      ...(crossTeamRequestFence() ? { project: crossTeamRequestFence()! } : {}),
      agentId: actingAgentId,
      projectId: { in: projectIds },
      ...(agentScopeEnforced() ? { status: 'Accepted' as const, agent: { userId, revokedAt: null } } : {}),
    },
    select: { projectId: true },
  })
  return new Set(rows.map((row) => row.projectId))
}

export class AgentBoardInviteScopeError extends RefusalError {
  readonly status = 403

  constructor() {
    super({ status: 403, reason: 'forbidden', message: 'This agent is not a member of this board. Ask the board owner to add it.' })
    this.name = 'AgentBoardInviteScopeError'
  }
}

export async function assertAgentBoardInviteScope(
  member: AgentBoardScopeMember,
  projectId: ProjectId,
  userId: UserId,
  actingAgentId?: AgentId | null
): Promise<void> {
  if (!actingAgentId) return
  const inScope = await getAgentBoardScope(member, actingAgentId, userId, [projectId])
  recordAgentBoardScopeMiss(projectId, 'write')
  if (!inScope.has(projectId)) throw new AgentBoardInviteScopeError()
}
