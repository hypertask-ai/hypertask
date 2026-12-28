import type { AgentId, ProjectId, TaskId } from "@/lib/ids";
import type { Prisma } from "@prisma/client";
import { persistAgentRunStoppedWebhook } from "@/lib/agentWebhooks/outbox";
import { NONTERMINAL_AGENT_RUN_STATUSES, serializeAgentRun } from "./model";

export type StoppedAgentRuns = { stoppedRuns: number; deliveryIds: string[] };

export async function stopAgentRuns(
  tx: Prisma.TransactionClient,
  where: Omit<Prisma.AgentRunWhereInput, "status">,
  now = new Date(),
): Promise<StoppedAgentRuns> {
  const openRuns = { ...where, status: { in: NONTERMINAL_AGENT_RUN_STATUSES } };
  const runs = await tx.agentRun.findMany({
    relationLoadStrategy: "join",
    where: openRuns,
    include: { task: { select: { projectId: true, ticketNumber: true, title: true } } },
  });
  const result: StoppedAgentRuns = { stoppedRuns: 0, deliveryIds: [] };
  for (const { task, ...run } of runs) {
    const change = { status: "STOPPED" as const, stoppedById: null, lastActivityAt: now };
    const stopped = await tx.agentRun.updateMany({ where: { ...openRuns, id: run.id }, data: change });
    if (stopped.count === 0) continue;
    result.stoppedRuns += 1;
    const deliveryId = await persistAgentRunStoppedWebhook(tx, {
      agentId: run.agentId as AgentId,
      projectId: task?.projectId as ProjectId | undefined ?? null,
      taskId: run.taskId as TaskId | null,
      ticketNumber: task?.ticketNumber ?? null,
      taskTitle: task?.title ?? null,
      actor: { userId: null, agentId: null, displayName: "Hypertask" },
      runId: run.id,
      run: serializeAgentRun({ ...run, ...change }),
    });
    if (deliveryId) result.deliveryIds.push(deliveryId);
  }
  return result;
}
