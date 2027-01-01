import type { AgentId, UserId } from "@/lib/ids";
import prisma from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { accessibleAgentChatTurnWhere, sharedTeamAgentChatWhere } from "@/lib/agents/teamChat";
import {
  AGENT_CHAT_STOPPED_MESSAGE,
  AGENT_CHAT_TIMEOUT_MESSAGE,
  AGENT_RUN_STALE_AFTER_MS,
  NONTERMINAL_AGENT_RUN_STATUSES,
  serializeAgentRun,
} from "./model";
import {
  persistAgentRunStoppedWebhook,
  publishAgentWebhookDeliveries,
} from "@/lib/agentWebhooks/outbox";
import { broadcastChatSession } from "@/lib/agents/chatBroadcast";
import type { AgentRunPrincipal } from "./service";

async function reconcileAgentChatTurn(
  principal: AgentRunPrincipal,
  sessionId: string,
  stop: boolean,
  now: Date,
) {
  if (principal.source !== "browser") return null;
  const result = await prisma.$transaction(async (tx) => {
    const [lockedSession] = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "ChatSession" WHERE id = ${sessionId} AND "agentId" IS NOT NULL FOR UPDATE`;
    if (!lockedSession) return null;
    const turnSessionSelect = {
      messages: {
        orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }], take: 1,
        select: { id: true, role: true, createdAt: true, isDelivered: true },
      },
      agentRuns: {
        where: { status: { in: NONTERMINAL_AGENT_RUN_STATUSES } },
        orderBy: [{ lastActivityAt: "desc" as const }, { id: "desc" as const }], take: 1,
        include: { activities: { where: { type: "ELICITATION" as const, selectedAt: null }, orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }], take: 1 } },
      },
    } satisfies Prisma.ChatSessionSelect;
    const session =
      (await tx.chatSession.findFirst({
        where: { id: sessionId, userId: principal.userId, agentId: { not: null } },
        relationLoadStrategy: "join",
        select: turnSessionSelect,
      })) ??
      (await tx.chatSession.findFirst({
        where: { id: sessionId, ...sharedTeamAgentChatWhere(principal.userId) },
        relationLoadStrategy: "join",
        select: turnSessionSelect,
      }));
    if (!session) return null;
    const message = session.messages[0];
    if (message?.role !== "human" || !message.isDelivered) return stop ? null : { awaiting: false };
    const [candidateRun] = session.agentRuns;
    const unbound = !candidateRun?.chatPromptMessageId;
    const run =
      candidateRun && (stop || unbound || candidateRun.chatPromptMessageId === message.id)
        ? candidateRun
        : null;
    const expired = now.getTime() - message.createdAt.getTime() >= AGENT_RUN_STALE_AFTER_MS;
    if (!stop && (!expired || run?.activities.some((activity) => activity.createdAt >= message.createdAt))) {
      return { awaiting: true, run: run ? { id: run.id } : null };
    }
    const marker = await tx.chatMessage.createMany({
      data: [{
        sessionId,
        content: stop ? AGENT_CHAT_STOPPED_MESSAGE : AGENT_CHAT_TIMEOUT_MESSAGE,
        role: "assistant",
        isDelivered: false,
        replyToMessageId: message.id,
        createdAt: now,
      }],
      skipDuplicates: true,
    });
    if (marker.count === 0 && !(stop && run)) return stop ? null : { awaiting: false };
    let deliveryId: string | null = null;
    if (run) {
      const stoppedById = stop ? principal.userId : null;
      const stopped = await tx.agentRun.updateMany({
        where: { id: run.id, status: { in: NONTERMINAL_AGENT_RUN_STATUSES } },
        data: { status: "STOPPED", stoppedById, lastActivityAt: now },
      });
      if (stopped.count === 0) throw new Error("Agent chat run changed while stopping");
      deliveryId = await persistAgentRunStoppedWebhook(tx, {
        agentId: run.agentId as AgentId,
        projectId: null,
        taskId: null,
        ticketNumber: null,
        taskTitle: null,
        actor: {
          userId: stop ? principal.userId : null,
          agentId: null,
          displayName: stop ? principal.displayName : "Agent Chat timeout",
        },
        runId: run.id,
        run: serializeAgentRun({
          ...run, status: "STOPPED", stoppedById, lastActivityAt: now,
        }),
      });
    }
    await tx.chatSession.update({ where: { id: sessionId }, data: { updatedAt: now }, select: { id: true } });
    return { awaiting: false, changed: true, deliveryId };
  });

  if (result?.deliveryId) await publishAgentWebhookDeliveries([result.deliveryId]);
  if (result?.changed) await broadcastChatSession(sessionId, [principal.userId]);
  return result;
}

export async function readAgentChatTurn(principal: AgentRunPrincipal, sessionId: string, now = new Date()) {
  if (principal.source !== "browser") return null;
  const latest = await prisma.chatMessage.findFirst({
    where: { sessionId, session: accessibleAgentChatTurnWhere(principal.userId) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { role: true, isDelivered: true, createdAt: true },
  });
  if (!latest) return null;
  if (latest.role !== "human" || !latest.isDelivered) return { awaiting: false, run: null };
  if (now.getTime() - latest.createdAt.getTime() < AGENT_RUN_STALE_AFTER_MS) return { awaiting: true, run: null };
  const result = await reconcileAgentChatTurn(principal, sessionId, false, now);
  return result ? { awaiting: result.awaiting, run: result.awaiting ? result.run : null } : null;
}
export async function stopAgentChatTurn(principal: AgentRunPrincipal, sessionId: string, now = new Date()) {
  return (await reconcileAgentChatTurn(principal, sessionId, true, now))?.changed || null;
}

export async function sweepExpiredAgentChatTurns(now = new Date()) {
  const sessions = await prisma.$queryRaw<Array<{ id: string; userId: UserId }>>`
    SELECT s.id, s."userId" FROM "ChatSession" s
    JOIN LATERAL (SELECT m.id, m.role, m."createdAt", m."isDelivered" FROM "ChatMessage" m WHERE m."sessionId" = s.id ORDER BY m."createdAt" DESC, m.id DESC LIMIT 1) latest ON true
    WHERE s."agentId" IS NOT NULL AND latest.role = 'human' AND latest."isDelivered"
      AND latest."createdAt" <= ${new Date(now.getTime() - AGENT_RUN_STALE_AFTER_MS)}
      AND NOT EXISTS (SELECT 1 FROM "AgentRun" r JOIN "AgentRunActivity" a ON a."runId" = r.id
        WHERE r."chatSessionId" = s.id AND r.status::text = ANY(${[...NONTERMINAL_AGENT_RUN_STATUSES]}) AND a.type = 'ELICITATION' AND a."selectedAt" IS NULL AND a."createdAt" >= latest."createdAt")
    ORDER BY latest."createdAt", latest.id LIMIT 25
  `;
  let changed = 0;
  for (const session of sessions) {
    try {
      if ((await reconcileAgentChatTurn(
        { userId: session.userId, agentId: null, displayName: "Agent Chat timeout", source: "browser" },
        session.id, false, now,
      ))?.changed) changed += 1;
    } catch (error) {
      console.warn("[agent-chat] timeout sweep failed", session.id, error);
    }
  }
  return changed;
}
