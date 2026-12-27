import type { TaskId, UserId, AgentId } from "@/lib/ids";
import type { Prisma } from "@prisma/client";
import { publishAgentWebhookDeliveries } from "@/lib/agentWebhooks/outbox";
import prisma from "@/lib/prisma";
import { HTPR_10378_STALE_AGENT_RUN_CLEANUP_FLAG as FLAG, isFeatureEnabled } from "@/lib/flags";
import { AGENT_TASK_RUN_EXPIRE_AFTER_MS, NONTERMINAL_AGENT_RUN_STATUSES } from "./model";
import { stopAgentRuns, type StoppedAgentRuns } from "./stopRuns";

export async function closeTaskAgentRuns(tx: Prisma.TransactionClient, taskId: TaskId | number, userId: UserId | number, now = new Date()): Promise<StoppedAgentRuns> {
  if (!(await isFeatureEnabled(FLAG, userId))) return { stoppedRuns: 0, deliveryIds: [] };
  return stopAgentRuns(tx, { taskId }, now);
}

export async function releaseRevokedAgentWork(tx: Pick<Prisma.TransactionClient, "agentRun" | "taskLease">, agentId: AgentId | string, userId: UserId | number, now = new Date()): Promise<{ closedRuns: number; clearedLeases: number }> {
  if (!(await isFeatureEnabled(FLAG, userId))) return { closedRuns: 0, clearedLeases: 0 };
  const { count: closedRuns } = await tx.agentRun.updateMany({
    where: { agentId, status: { in: NONTERMINAL_AGENT_RUN_STATUSES } },
    data: { status: "STOPPED", stoppedById: null, lastActivityAt: now },
  });
  const clearedLeases = (await tx.taskLease.deleteMany({ where: { agentId } })).count;
  return { closedRuns, clearedLeases };
}

export async function expireStaleAgentTaskRuns(now = new Date(), userId = 0): Promise<number> {
  if (!(await isFeatureEnabled(FLAG, userId))) return 0;
  const expiredBefore = new Date(now.getTime() - AGENT_TASK_RUN_EXPIRE_AFTER_MS);
  const abandoned: Prisma.AgentRunWhereInput = {
    OR: [
      { taskId: { not: null }, lastActivityAt: { lte: expiredBefore } },
      { agent: { revokedAt: { not: null } } },
    ],
  };
  const candidates = await prisma.agentRun.findMany({
    where: { ...abandoned, status: { in: NONTERMINAL_AGENT_RUN_STATUSES } },
    select: { id: true },
    orderBy: { lastActivityAt: "asc" },
  });
  let expiredRuns = 0;
  for (const { id } of candidates) {
    try {
      const { stoppedRuns, deliveryIds } = await prisma.$transaction((tx) => stopAgentRuns(tx, { ...abandoned, id }, now));
      expiredRuns += stoppedRuns;
      await publishAgentWebhookDeliveries(deliveryIds);
    } catch (error) {
      console.error("[agent-run] stale run cleanup failed", id, error);
    }
  }
  return expiredRuns;
}
