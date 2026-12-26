import type { Agent, Prisma } from "@prisma/client";

import type { AgentRuntimeSnapshot } from "@/lib/agents/runtimeState";
import { agentIdSchema } from "../ids";

export type AgentPoolScope = {
  sourceScopeWhere: Prisma.TaskWhereInput;
  eligiblePoolWhere: Prisma.TaskWhereInput;
  assignedWhere: Prisma.TaskWhereInput;
};

export function agentPoolScope(input: {
  agentId: Agent["id"];
  boardIds: number[];
  sourceSections: AgentRuntimeSnapshot["sourceSections"];
  scopeLabel: string | null;
}): AgentPoolScope {
  const agentId = agentIdSchema.parse(input.agentId);
  const boardScopeWhere: Prisma.TaskWhereInput = {
    projectId: { in: input.boardIds },
    status: "Normal",
    archivedAt: null,
    deletedAt: null,
  };
  const sourceScopeWhere: Prisma.TaskWhereInput = {
    ...boardScopeWhere,
    ...(input.scopeLabel
      ? { taskLabels: { some: { label: { value: input.scopeLabel } } } }
      : {}),
    ...(input.sourceSections.length > 0
      ? {
          OR: input.sourceSections.map(({ boardId, section }) => ({
            projectId: boardId,
            section,
          })),
        }
      : {}),
  };
  return {
    sourceScopeWhere,
    eligiblePoolWhere: {
      AND: [
        sourceScopeWhere,
        {
          assignees: {
            none: { agentId: { not: null, notIn: [agentId] } },
          },
        },
      ],
    },
    assignedWhere: {
      AND: [boardScopeWhere, { assignees: { some: { agentId } } }],
    },
  };
}
