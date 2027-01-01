import type { ProjectId, TaskId, UserId } from "@/lib/ids";
import crypto from "crypto";
import { Status, type Prisma } from "@prisma/client";
import { recordAgentBoardScopeMiss } from "@/lib/auth/agentScope";
import { refreshBoardForAgentRun } from "@/lib/agentStatus/boardRefresh";
import { publishAgentWebhookDeliveries } from "@/lib/agentWebhooks/outbox";
import { lockAgentMutationFence, lockTaskTeamScope } from "@/lib/mcp/tasks/agentMutationFence";
import prisma from "@/lib/prisma";
import { AGENT_CHAT_EVENT, broadcast, broadcastTaskComment, userChannel } from "@/lib/realtime/server";
import { projectContentAccessWhere } from "@/utils/controllers/projects/getAllIncludes";
import { AGENT_TASK_RUN_EXPIRE_AFTER_MS, AgentRunActivityConflictError, NONTERMINAL_AGENT_RUN_STATUSES, agentRunActivityMatchesInput, serializeAgentRunActivity, type AgentRunActivityInput, type SerializedAgentRunActivity } from "./model";
import type { AgentRunPrincipal } from "./service";
import { stopAgentRuns } from "./stopRuns";

export type RecordAgentLogThoughtResult = { status: "unreachable" } | { status: "written"; activity: SerializedAgentRunActivity; duplicate: boolean };

export async function recordAgentLogThought(
  principal: AgentRunPrincipal,
  taskId: TaskId,
  input: AgentRunActivityInput,
  idempotencyKey: string | null,
  now = new Date(),
): Promise<RecordAgentLogThoughtResult> {
  if (!principal.agentId) return { status: "unreachable" };
  const agentId = principal.agentId;
  const expiredBefore = new Date(now.getTime() - AGENT_TASK_RUN_EXPIRE_AFTER_MS);
  const outcome = await prisma.$transaction(async (tx) => {
    await lockAgentMutationFence(tx, taskId as TaskId);
    await lockTaskTeamScope(tx, taskId as TaskId, principal.userId, agentId, principal.teamScope);
    const task = await tx.task.findFirst({
      where: { id: taskId, status: { not: Status.Deleted }, project: { ...projectContentAccessWhere(principal.userId, agentId, principal.teamScope), status: { not: Status.Deleted } } },
      select: { id: true, projectId: true },
    });
    if (!task) return null;
    recordAgentBoardScopeMiss(task.projectId, "write");
    const openRun = await tx.agentRun.findFirst({ where: { agentId, taskId: task.id, chatSessionId: null, status: { in: NONTERMINAL_AGENT_RUN_STATUSES } }, select: { id: true, lastActivityAt: true } });
    let liveRun = openRun;
    let stoppedDeliveryIds: string[] = [];
    if (openRun && openRun.lastActivityAt <= expiredBefore) {
      stoppedDeliveryIds = (await stopAgentRuns(tx, { id: openRun.id, lastActivityAt: { lte: expiredBefore } }, now)).deliveryIds;
      liveRun = null;
    }
    if (idempotencyKey !== null) {
      const existing = liveRun
        ? await tx.agentRunActivity.findUnique({ where: { runId_idempotencyKey: { runId: liveRun.id, idempotencyKey } } })
        : await tx.agentRunActivity.findFirst({ where: { idempotencyKey, run: { agentId, taskId: task.id } } });
      if (existing) {
        if (!agentRunActivityMatchesInput(existing, input)) throw new AgentRunActivityConflictError("Idempotency-Key was already used with different activity data");
        return { activity: serializeAgentRunActivity(existing), duplicate: true, taskId: task.id, projectId: task.projectId, keptOpen: Boolean(liveRun), stoppedDeliveryIds };
      }
    }
    const runId = liveRun ? liveRun.id : crypto.randomUUID();
    if (liveRun) {
      await tx.agentRun.updateMany({ where: { id: liveRun.id, status: { in: NONTERMINAL_AGENT_RUN_STATUSES } }, data: { status: "ACTIVE", ...(liveRun.lastActivityAt <= now ? { lastActivityAt: now } : {}) } });
    } else {
      await tx.agentRun.create({ data: { id: runId, agentId, taskId: task.id, chatSessionId: null, trigger: "RUNTIME", title: null, status: "DONE", createdAt: now, lastActivityAt: now }, select: { id: true } });
    }
    const stored = await tx.agentRunActivity.create({
      data: { id: crypto.randomUUID(), runId, type: input.type, text: input.text, link: input.link, idempotencyKey, createdAt: now, ...(input.options ? { options: input.options as unknown as Prisma.InputJsonValue } : {}) },
    });
    return { activity: serializeAgentRunActivity(stored), duplicate: false, taskId: task.id, projectId: task.projectId, keptOpen: Boolean(liveRun), stoppedDeliveryIds };
  });
  if (!outcome) return { status: "unreachable" };
  await publishAgentWebhookDeliveries(outcome.stoppedDeliveryIds);
  if (!outcome.duplicate) {
    if (outcome.keptOpen) void refreshBoardForAgentRun(outcome.projectId as ProjectId, principal.userId, { lifecycle: false, taskId: outcome.taskId as TaskId }).catch((e) => console.warn("[agent-run] board activity broadcast failed", e));
    void broadcastTaskComment(outcome.taskId, { originUserId: principal.userId }).catch((e) => console.warn("[agent-run] task activity broadcast failed", e));
    void broadcast(userChannel(principal.userId as UserId), AGENT_CHAT_EVENT, { agentId }).catch((e) => console.warn("[agent-run] Agent Chat activity broadcast failed", e));
  }
  return { status: "written", activity: outcome.activity, duplicate: outcome.duplicate };
}
