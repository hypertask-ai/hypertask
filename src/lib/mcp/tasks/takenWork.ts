import { DecisionRequestStatus, type Prisma, type Task } from "@prisma/client";
import { AGENT_TASK_RUN_EXPIRE_AFTER_MS, NONTERMINAL_AGENT_RUN_STATUSES } from "@/lib/agentRuns/model";
import { projectIdSchema } from "@/lib/ids";
import { blockerStillOpen } from "@/lib/mcp/tasks/blockerStillOpen";

type RecordedBlocker = Pick<Task, "status" | "section" | "projectId">;

export function takenWorkWhere(
  callerAgentId: string | null,
  now: Date = new Date(),
): Prisma.TaskWhereInput {
  return {
    pullRequests: { none: { lifecycle: "open" } },
    decisionRequests: { none: { status: DecisionRequestStatus.Pending } },
    agentRuns: {
      none: {
        status: { in: NONTERMINAL_AGENT_RUN_STATUSES },
        lastActivityAt: { gt: new Date(now.getTime() - AGENT_TASK_RUN_EXPIRE_AFTER_MS) },
        agent: { revokedAt: null },
        ...(callerAgentId ? { NOT: { agentId: callerAgentId } } : {}),
      },
    },
  };
}

export function hasOpenRecordedBlocker(
  task: {
    relatedFromTasks: Array<{ targetTask: RecordedBlocker }>;
    relatedToTasks: Array<{ sourceTask: RecordedBlocker }>;
  },
  doneTitlesByProject: ReadonlyMap<number, ReadonlySet<string> | undefined>,
): boolean {
  const blockers = [
    ...task.relatedFromTasks.map((relation) => relation.targetTask),
    ...task.relatedToTasks.map((relation) => relation.sourceTask),
  ];
  return blockers.some((blocker) =>
    blockerStillOpen(blocker, doneTitlesByProject.get(projectIdSchema.parse(blocker.projectId))),
  );
}
