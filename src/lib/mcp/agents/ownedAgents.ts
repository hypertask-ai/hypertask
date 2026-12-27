import type { AgentId, TeamId, UserId } from '@/lib/ids'
import type { Prisma, PrismaClient } from '@prisma/client'

import { agentWithinTeamWhere } from '@/lib/mcp/managementKeyTeamScope'

export type OwnedAgentRow = {
  id: string
  displayName: string
  revokedAt: Date | null
  createdAt: Date
  visibility: 'PRIVATE' | 'TEAM'
  members: Array<{
    project: {
      id: number
      name: string
      title: string | null
    }
  }>
}

type WriteCount = { count: number }
type AgentRowForDelete = {
  id: string
  displayName: string
  runtimeGeneration: number
  visibility: 'PRIVATE' | 'TEAM'
}

type AgentManagementTransaction = {
  $executeRawUnsafe?(query: string, ...values: unknown[]): Promise<unknown>
  agent: {
    findFirst(args: {
      where: Prisma.AgentWhereInput
      select: { id: true; displayName: true; runtimeGeneration: true; visibility: true }
    }): Promise<AgentRowForDelete | null>
    updateMany(args: {
      where: Prisma.AgentWhereInput
      data: { runtimeGeneration: { increment: 1 } }
    }): Promise<WriteCount>
    delete(args: { where: { id: string } }): Promise<unknown>
  }
  assignees: {
    deleteMany(args: { where: { agentId: AgentId | string } }): Promise<WriteCount>
    updateMany(args: {
      where: { agentAssignerId: string }
      data: { agentAssignerId: null }
    }): Promise<WriteCount>
  }
  member: {
    deleteMany(args: { where: { agentId: AgentId | string } }): Promise<WriteCount>
  }
  follower: {
    deleteMany(args: { where: { agentId: AgentId | string } }): Promise<WriteCount>
  }
  comment: {
    updateMany(args: {
      where: { agentId: AgentId | string }
      data: { agentId: null; agentDisplayName: string }
    }): Promise<WriteCount>
  }
  taskLease: {
    deleteMany(args: { where: { agentId: AgentId | string } }): Promise<WriteCount>
  }
  section: {
    updateMany(args: {
      where: { autoAssignAgentId: AgentId | string }
      data: { autoAssignAgentId: null }
    }): Promise<WriteCount>
  }
  task: {
    updateMany(args: {
      where: { agentId: AgentId | string }
      data: { agentId: null }
    }): Promise<WriteCount>
  }
  page: {
    updateMany(args: {
      where: { agentId: AgentId | string }
      data: { agentId: null }
    }): Promise<WriteCount>
  }
  report: {
    updateMany(args: {
      where: { agentId: AgentId | string }
      data: { agentId: null }
    }): Promise<WriteCount>
  }
  taskEvidence: {
    updateMany(args: {
      where: { agentId: AgentId | string }
      data: { agentId: null }
    }): Promise<WriteCount>
  }
  taskSession: {
    updateMany(args: {
      where: { agentId: AgentId | string }
      data: { agentId: null }
    }): Promise<WriteCount>
  }
  decisionRequest: {
    updateMany(args: {
      where: { agentId: AgentId | string }
      data: { agentId: null }
    }): Promise<WriteCount>
  }
  description: {
    updateMany(args: {
      where: { agentId: AgentId | string }
      data: { agentId: null }
    }): Promise<WriteCount>
  }
  priority: {
    updateMany(args: {
      where: { addedByAgentId: AgentId | string }
      data: { addedByAgentId: null }
    }): Promise<WriteCount>
  }
  estimate: {
    updateMany(args: {
      where: { addedByAgentId: AgentId | string }
      data: { addedByAgentId: null }
    }): Promise<WriteCount>
  }
  notification: {
    updateMany(args: {
      where: { agentId: AgentId | string } | { fromAgentId: AgentId | string }
      data: { agentId: null } | { fromAgentId: null }
    }): Promise<WriteCount>
  }
  webhookSubscription: {
    updateMany(args: {
      where: { agentId: AgentId | string; projectId?: { not: null } }
      data: { agentId: null } | { active: false }
    }): Promise<WriteCount>
  }
  oAuthAuthorizationCode: {
    updateMany(args: {
      where: { agent_id: string }
      data: { agent_id: null }
    }): Promise<WriteCount>
  }
  chatSession: {
    updateMany(args: {
      where: { agentId: AgentId | string }
      data: { agentId: null }
    }): Promise<WriteCount>
  }
}

export type AgentManagementDatabase = AgentManagementTransaction & {
  agent: AgentManagementTransaction['agent'] & {
    findMany(args: {
      where: Prisma.AgentWhereInput
      orderBy: { createdAt: 'desc' }
      select: {
        id: true
        displayName: true
        revokedAt: true
        createdAt: true
        visibility: true
        credentialTeamId: true
        members: {
          orderBy: { id: 'asc' }
          select: {
            project: {
              select: { id: true; name: true; title: true }
            }
          }
        }
      }
    }): Promise<Array<OwnedAgentRow & { credentialTeamId: TeamId | string | null }>>
  }
  $transaction<T>(
    callback: (transaction: AgentManagementTransaction) => Promise<T>,
    options?: { isolationLevel: 'Serializable'; timeout: number }
  ): Promise<T>
}

export type OwnedAgent = {
  id: string
  display_name: string
  revoked: boolean
  created_at: string
  visibility: 'PRIVATE' | 'TEAM'
  boards: Array<{ id: number; name: string }>
  team_bound?: boolean
}

export type OwnedAgentDetail = OwnedAgent & {
  prompt: string | null
}

export type DeleteOwnedAgentResult = {
  id: string
  deleted_board_memberships: number
  deleted_task_assignments: number
  comment_tombstones: number
}

export async function listOwnedAgents(
  database: AgentManagementDatabase,
  userId: UserId | number,
  teamId?: TeamId | string,
  options: { teamBound?: boolean } = {}
): Promise<OwnedAgent[]> {
  const agents = await database.agent.findMany({
    where: {
      userId,
      archivedAt: null,
      ...(teamId ? agentWithinTeamWhere(teamId) : {}),
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      displayName: true,
      revokedAt: true,
      createdAt: true,
      visibility: true,
      credentialTeamId: true,
      members: {
        orderBy: { id: 'asc' },
        select: {
          project: {
            select: { id: true, name: true, title: true },
          },
        },
      },
    },
  })

  return agents.map((agent) =>
    options.teamBound
      ? { ...toOwnedAgent(agent), team_bound: agent.credentialTeamId != null }
      : toOwnedAgent(agent)
  )
}

function toOwnedAgent(agent: OwnedAgentRow): OwnedAgent {
  return {
    id: agent.id,
    display_name: agent.displayName,
    revoked: agent.revokedAt !== null,
    created_at: agent.createdAt.toISOString(),
    visibility: agent.visibility,
    boards: Array.from(
      new Map(
        agent.members.map(({ project }) => [
          project.id,
          { id: project.id, name: project.title ?? project.name },
        ])
      ).values()
    ),
  }
}

export async function getOwnedAgent(
  database: Pick<PrismaClient, 'agent'>,
  userId: UserId | number,
  agentId: AgentId | string,
  teamId?: TeamId | string
): Promise<OwnedAgentDetail | null> {
  const agent = await database.agent.findFirst({
    where: {
      id: agentId,
      userId,
      archivedAt: null,
      ...(teamId ? agentWithinTeamWhere(teamId) : {}),
    },
    select: {
      id: true,
      displayName: true,
      revokedAt: true,
      createdAt: true,
      visibility: true,
      prompt: true,
      members: {
        orderBy: { id: 'asc' },
        select: {
          project: {
            select: { id: true, name: true, title: true },
          },
        },
      },
    },
  })
  if (!agent) return null
  return { ...toOwnedAgent(agent), prompt: agent.prompt }
}

function isSerializationConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2034'
  )
}

export async function deleteOwnedAgent(
  database: AgentManagementDatabase,
  userId: UserId | number,
  agentId: AgentId | string,
  invalidateRuntime?: (agentId: AgentId | string, fenceGeneration?: number) => Promise<void>
): Promise<DeleteOwnedAgentResult | null> {
  let deleted: (DeleteOwnedAgentResult & { runtime_generation: number }) | null = null

  for (let attempt = 0; ; attempt += 1) {
    try {
      deleted = await database.$transaction(
        async (transaction) => {
          const agent = await transaction.agent.findFirst({
            where: { id: agentId, userId },
            select: { id: true, displayName: true, runtimeGeneration: true, visibility: true },
          })
          if (!agent) return null

          const claimed = await transaction.agent.updateMany({
            where: { id: agent.id, userId },
            data: { runtimeGeneration: { increment: 1 } },
          })
          if (claimed.count !== 1) return null

          const tombstonedComments = await transaction.comment.updateMany({
            where: { agentId: agent.id },
            data: { agentId: null, agentDisplayName: agent.displayName },
          })
          const deletedAssignments = await transaction.assignees.deleteMany({
            where: { agentId: agent.id },
          })
          await transaction.assignees.updateMany({
            where: { agentAssignerId: agent.id },
            data: { agentAssignerId: null },
          })
          const deletedMemberships = await transaction.member.deleteMany({
            where: { agentId: agent.id },
          })
          await transaction.follower.deleteMany({
            where: { agentId: agent.id },
          })
          await transaction.taskLease.deleteMany({
            where: { agentId: agent.id },
          })
          await transaction.section.updateMany({
            where: { autoAssignAgentId: agent.id },
            data: { autoAssignAgentId: null },
          })
          await transaction.task.updateMany({
            where: { agentId: agent.id },
            data: { agentId: null },
          })
          await transaction.page.updateMany({
            where: { agentId: agent.id },
            data: { agentId: null },
          })
          await transaction.report.updateMany({
            where: { agentId: agent.id },
            data: { agentId: null },
          })
          await transaction.taskEvidence.updateMany({
            where: { agentId: agent.id },
            data: { agentId: null },
          })
          await transaction.taskSession.updateMany({
            where: { agentId: agent.id },
            data: { agentId: null },
          })
          await transaction.decisionRequest.updateMany({
            where: { agentId: agent.id },
            data: { agentId: null },
          })
          await transaction.description.updateMany({
            where: { agentId: agent.id },
            data: { agentId: null },
          })
          await transaction.priority.updateMany({
            where: { addedByAgentId: agent.id },
            data: { addedByAgentId: null },
          })
          await transaction.estimate.updateMany({
            where: { addedByAgentId: agent.id },
            data: { addedByAgentId: null },
          })
          await transaction.notification.updateMany({
            where: { agentId: agent.id },
            data: { agentId: null },
          })
          await transaction.notification.updateMany({
            where: { fromAgentId: agent.id },
            data: { fromAgentId: null },
          })
          await transaction.webhookSubscription.updateMany({
            where: { agentId: agent.id, projectId: { not: null } },
            data: { active: false },
          })
          await transaction.webhookSubscription.updateMany({
            where: { agentId: agent.id },
            data: { agentId: null },
          })
          await transaction.oAuthAuthorizationCode.updateMany({
            where: { agent_id: agent.id },
            data: { agent_id: null },
          })
          await transaction.chatSession.updateMany({
            where: { agentId: agent.id },
            data: { agentId: null },
          })
          if (agent.visibility === "PRIVATE") {
            await transaction.$executeRawUnsafe?.(`UPDATE "Comment" SET activity = jsonb_set(jsonb_set(activity, '{data,waitingOnPrivate}', 'true'::jsonb, true), '{data,waitingOnAgentOwnerId}', to_jsonb($2::int), true) WHERE activity->>'type' = 'TaskWaitingOn' AND activity #>> '{data,waitingOnAgentId}' = $1`, agent.id, userId)
            await transaction.$executeRawUnsafe?.(`DELETE FROM "Task_Summary" WHERE "taskId" IN (SELECT "taskId" FROM "Comment" WHERE activity->>'type' = 'TaskWaitingOn' AND activity #>> '{data,waitingOnAgentId}' = $1)`, agent.id) }
          await transaction.agent.delete({ where: { id: agent.id } })

          return {
            id: agent.id,
            deleted_board_memberships: deletedMemberships.count,
            deleted_task_assignments: deletedAssignments.count,
            comment_tombstones: tombstonedComments.count,
            runtime_generation: agent.runtimeGeneration,
          }
        },
        { isolationLevel: 'Serializable', timeout: 30_000 }
      )
      break
    } catch (error) {
      if (!isSerializationConflict(error) || attempt >= 2) throw error
    }
  }

  if (!deleted) return null

  if (invalidateRuntime) {
    try {
      await invalidateRuntime(deleted.id, deleted.runtime_generation + 1)
    } catch (error) {
      console.warn('[Agent runtime] Snapshot invalidation failed:', error)
    }
  }

  const { runtime_generation: _runtimeGeneration, ...result } = deleted
  return result
}
