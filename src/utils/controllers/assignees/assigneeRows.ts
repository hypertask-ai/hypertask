import type { Prisma } from "@prisma/client";
import type { AgentId, UserId } from "@/lib/identity";
import { boardAgentVisibilityWhere } from "@/lib/agents/visibility";
import type { UserId as LeaseUserId } from "@/lib/ids";
import { assignmentActivityUserSelect } from "../activities/createAssignedActivity";

const assigneeAgentSelect = { id: true, userId: true, photoURL: true, displayName: true } satisfies Prisma.AgentSelect;

export const assigneeInclude = {
  user: { select: assignmentActivityUserSelect },
  agent: { select: assigneeAgentSelect },
  agentAssigner: { select: assigneeAgentSelect },
} satisfies Prisma.AssigneesInclude;

export type AssigneeRow = Prisma.AssigneesGetPayload<{ include: typeof assigneeInclude }>;

export type AssigneeRemovalTarget =
  | { kind: "row"; row: Pick<AssigneeRow, "id" | "agentId"> }
  | { kind: "person-and-own-agents" }
  | { kind: "agents"; agentIds: AgentId[] };

export function assigneeRemovalWhere(
  target: AssigneeRemovalTarget,
  { taskId, userId, currentUserId }: { taskId: number; userId: UserId; currentUserId: number },
): Prisma.AssigneesWhereInput {
  switch (target.kind) {
    case "row":
      return { id: target.row.id, taskId, userId, agentId: target.row.agentId };
    case "agents":
      return { taskId, agentId: { in: target.agentIds }, agent: boardAgentVisibilityWhere(currentUserId as LeaseUserId) };
    case "person-and-own-agents":
      return { taskId, userId, OR: [{ agentId: null }, { agent: { userId: currentUserId } }] };
  }
}
