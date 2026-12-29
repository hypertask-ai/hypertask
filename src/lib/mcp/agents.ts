import type { Agent, Member, Project, User } from "@prisma/client";
import type { ProjectId, UserId } from "@/lib/ids";
import prisma from '@/lib/prisma';
import {
  accessibleAgentMembershipWhere,
  isAgentVisibleToUser,
  type AgentVisibility,
} from '@/lib/agents/visibility';

export interface McpAgentSummary {
  id: string;
  displayName: string;
}

export const mcpAgentSelect = {
  id: true,
  displayName: true,
  photoURL: true,
} as const;

export function mcpVisibleAgentSelect(userId: User["id"], projectId?: Project["id"]) {
  return {
    ...mcpAgentSelect,
    userId: true,
    visibility: true,
    members: {
      where: accessibleAgentMembershipWhere(userId as UserId, projectId as ProjectId | undefined),
      select: { projectId: true },
      ...(projectId === undefined ? {} : { take: 1 }),
    },
  } as const;
}

type AgentRow = {
  id: string;
  displayName: string;
  photoURL: string | null;
} | null | undefined;

export function mapMcpAgent(agent: AgentRow): McpAgentSummary | undefined {
  if (!agent) return undefined;
  return {
    id: agent.id,
    displayName: agent.displayName,
  };
}

export function mapVisibleMcpAgent(
  agent:
    | (NonNullable<AgentRow> & {
        userId: Agent["userId"];
        visibility: AgentVisibility;
        members: readonly { projectId: Member["projectId"] }[];
      })
    | null
    | undefined,
  userId: User["id"],
  projectId: Project["id"],
): McpAgentSummary | undefined {
  return agent && isAgentVisibleToUser(agent, userId as UserId, projectId as ProjectId)
    ? mapMcpAgent(agent)
    : undefined;
}

export async function getMcpSessionAgentSummary(
  agentId: Agent["id"] | null,
  userId: User["id"]
): Promise<McpAgentSummary | undefined> {
  if (!agentId) return undefined;
  const agentRow = await prisma.agent.findFirst({
    where: { id: agentId, userId, revokedAt: null },
    select: mcpAgentSelect,
  });
  return mapMcpAgent(agentRow);
}
