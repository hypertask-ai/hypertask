import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { HTPR_10378_STALE_AGENT_RUN_CLEANUP_FLAG as FLAG, isFeatureEnabled } from "@/lib/flags";
import type { AgentId, TaskId, UserId } from "@/lib/ids";
import { AGENT_TASK_RUN_EXPIRE_AFTER_MS, NONTERMINAL_AGENT_RUN_STATUSES } from "./model";

const nonterminal = { status: { in: NONTERMINAL_AGENT_RUN_STATUSES } };

export async function closeTaskAgentRuns(tx: Pick<Prisma.TransactionClient, "agentRun">, taskId: TaskId | number, userId: UserId | number): Promise<number> {
  if (!(await isFeatureEnabled(FLAG, userId))) return 0;
  return (await tx.agentRun.updateMany({ where: { taskId, ...nonterminal }, data: { status: "STOPPED" } })).count;
}

export async function releaseRevokedAgentWork(tx: Pick<Prisma.TransactionClient, "agentRun" | "taskLease">, agentId: AgentId | string, userId: UserId | number): Promise<{ closedRuns: number; clearedLeases: number }> {
  if (!(await isFeatureEnabled(FLAG, userId))) return { closedRuns: 0, clearedLeases: 0 };
  const closedRuns = (await tx.agentRun.updateMany({ where: { agentId, ...nonterminal }, data: { status: "STOPPED" } })).count;
  const clearedLeases = (await tx.taskLease.deleteMany({ where: { agentId } })).count;
  return { closedRuns, clearedLeases };
}

export async function expireStaleAgentTaskRuns(now = new Date(), userId = 0, db: Pick<Prisma.TransactionClient, "agentRun"> = prisma): Promise<number> {
  if (!(await isFeatureEnabled(FLAG, userId))) return 0;
  const expiredBefore = new Date(now.getTime() - AGENT_TASK_RUN_EXPIRE_AFTER_MS);
  const stale = await db.agentRun.updateMany({ where: { taskId: { not: null }, ...nonterminal, lastActivityAt: { lte: expiredBefore } }, data: { status: "STOPPED" } });
  const revoked = await db.agentRun.updateMany({ where: { ...nonterminal, agent: { revokedAt: { not: null } } }, data: { status: "STOPPED" } });
  return stale.count + revoked.count;
}
