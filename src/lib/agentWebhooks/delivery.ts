import type { Prisma } from "@prisma/client";
import { webhookCredentialAllows } from "@/lib/webhooks/credentialScope";
import { ACCESS_CHECK_UNAVAILABLE, resolveDeliveryAccess } from "@/lib/webhooks/deliveryAccess";
import prisma from "@/lib/prisma";
import { openWebhookSigningKey } from "@/lib/webhooks/signingKeyStore";
import { postSignedWebhook } from "@/lib/mcp/webhooks/delivery";
import { queueAgentWebhookDelivery } from "./queue";

export const AGENT_WEBHOOK_MAX_ATTEMPTS = 4;
const PROCESSING_LEASE_MS = 2 * 60 * 1000;
const RETRY_DELAYS_SECONDS = [0, 30, 5 * 60, 30 * 60] as const;

export function agentWebhookRetryDelaySeconds(attemptCount: number): number | null {
  if (attemptCount >= AGENT_WEBHOOK_MAX_ATTEMPTS) return null;
  return RETRY_DELAYS_SECONDS[attemptCount] ?? null;
}

export type AgentWebhookAttemptResult =
  | { status: "skipped" }
  | { status: "delivered"; statusCode: number }
  | { status: "retrying" | "failed"; statusCode: number | null; error: string | null };

type DeliveryClaim = {
  id: string;
  subscriptionId: string;
  attemptCount: number;
  processingAt: Date;
};

async function recordDelivered(
  tx: Prisma.TransactionClient,
  claim: DeliveryClaim,
  result: { statusCode: number | null },
): Promise<boolean> {
  const deliveredAt = new Date();
  const attemptCount = claim.attemptCount + 1;
  const owned = await tx.agentWebhookDelivery.updateMany({
    where: { id: claim.id, processingAt: claim.processingAt },
    data: {
      status: "delivered",
      attemptCount,
      processingAt: null,
      lastAttemptAt: deliveredAt,
      statusCode: result.statusCode,
      error: null,
      deliveredAt,
    },
  });
  if (owned.count === 0) {
    const kept = await tx.agentWebhookDelivery.updateMany({
      where: { id: claim.id, status: { notIn: ["delivered", "cancelled"] } },
      data: {
        status: "delivered",
        processingAt: null,
        lastAttemptAt: deliveredAt,
        statusCode: result.statusCode,
        error: null,
        deliveredAt,
      },
    });
    if (kept.count === 0) return false;
  }
  await tx.agentWebhookSubscription.updateMany({
    where: { id: claim.subscriptionId },
    data: { lastDeliveryAt: deliveredAt, lastDeliveryOk: true },
  });
  return true;
}

function openAuthHeader(
  subscription: { authHeaderName: string | null; authHeaderValue: string | null },
): { name: string; value: string } | null | "unreadable" {
  if (!subscription.authHeaderName || !subscription.authHeaderValue) return null;
  try {
    return {
      name: subscription.authHeaderName,
      value: openWebhookSigningKey(subscription.authHeaderValue),
    };
  } catch {
    return "unreadable";
  }
}

type ClaimedAgentDelivery = Prisma.AgentWebhookDeliveryGetPayload<{
  include: {
    subscription: {
      include: { agent: { select: { revokedAt: true; userId: true } } };
    };
  };
}>;

async function isAgentDeliveryAuthorized(delivery: ClaimedAgentDelivery): Promise<boolean> {
  const { payload, subscription } = delivery;
  if (!subscription.active || subscription.agent.revokedAt != null) return false;
  if (!await webhookCredentialAllows(subscription.agentId, payload, subscription)) return false;

  const content =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? payload
      : null;
  const projectId = content?.projectId ?? subscription.projectId;
  const taskId = content?.taskId;
  if (projectId == null && taskId == null) return true;
  if (
    typeof projectId !== "number" ||
    (subscription.projectId != null && subscription.projectId !== projectId) ||
    (taskId != null && typeof taskId !== "number")
  ) {
    return false;
  }
  const [project, task] = await Promise.all([
    prisma.project.findFirst({
      where: {
        id: projectId,
        status: { not: "Deleted" },
        members: { some: { agentId: subscription.agentId } },
      },
      select: { id: true },
    }),
    taskId != null
      ? prisma.task.findFirst({
          where: { id: taskId, projectId, status: { not: "Deleted" } },
          select: { id: true },
        })
      : { id: null },
  ]);
  return project != null && task != null;
}

async function postAgentDelivery(delivery: ClaimedAgentDelivery) {
  const authHeader = openAuthHeader(delivery.subscription);
  if (authHeader === "unreadable") {
    return { ok: false, statusCode: null, error: "Saved auth header could not be read" };
  }
  return postSignedWebhook({
    url: delivery.subscription.url,
    secret: delivery.subscription.secret,
    authHeader,
    event: delivery.event,
    deliveryId: delivery.id,
    body: JSON.stringify(delivery.payload),
  });
}

export async function deliverAgentWebhook(
  deliveryId: string,
): Promise<AgentWebhookAttemptResult> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - PROCESSING_LEASE_MS);
  const claimed = await prisma.agentWebhookDelivery.updateMany({
    where: {
      id: deliveryId,
      status: { in: ["pending", "retrying"] },
      attemptCount: { lt: AGENT_WEBHOOK_MAX_ATTEMPTS },
      nextAttemptAt: { lte: now },
      OR: [{ processingAt: null }, { processingAt: { lt: staleBefore } }],
    },
    data: { status: "processing", processingAt: now },
  });
  if (claimed.count === 0) return { status: "skipped" };

  const delivery = await prisma.agentWebhookDelivery.findFirst({
    relationLoadStrategy: "join",
    where: { id: deliveryId, processingAt: now },
    include: {
      subscription: {
        include: { agent: { select: { revokedAt: true, userId: true } } },
      },
    },
  });
  if (!delivery) return { status: "skipped" };

  const access = await resolveDeliveryAccess(delivery.id, () => isAgentDeliveryAuthorized(delivery));
  if (access === "denied") {
    await prisma.agentWebhookDelivery.updateMany({
      where: { id: delivery.id, processingAt: now },
      data: { status: "cancelled", processingAt: null },
    });
    return { status: "skipped" };
  }

  const payload = delivery.payload;
  const result = access === "unavailable" ? ACCESS_CHECK_UNAVAILABLE : await postAgentDelivery(delivery);
  const claim: DeliveryClaim = {
    id: delivery.id,
    subscriptionId: delivery.subscriptionId,
    attemptCount: delivery.attemptCount,
    processingAt: now,
  };
  const attemptCount = claim.attemptCount + 1;

  if (result.ok) {
    const recorded = await prisma.$transaction((tx) => recordDelivered(tx, claim, result));
    if (!recorded) return { status: "skipped" };
    return { status: "delivered", statusCode: result.statusCode! };
  }

  const nextDelay = agentWebhookRetryDelaySeconds(attemptCount);
  const failedPermanently = nextDelay == null;
  const failedAt = new Date();
  const nextAttemptAt = new Date(failedAt.getTime() + (nextDelay ?? 0) * 1000);
  const recorded = await prisma.$transaction(async (tx) => {
    const fenced = await tx.agentWebhookDelivery.updateMany({
      where: { id: delivery.id, processingAt: now },
      data: {
        status: failedPermanently ? "failed" : "retrying",
        attemptCount,
        processingAt: null,
        lastAttemptAt: failedAt,
        nextAttemptAt,
        statusCode: result.statusCode,
        error: result.error,
      },
    });
    if (fenced.count === 0) return false;
    await tx.agentWebhookSubscription.updateMany({
      where: { id: delivery.subscriptionId },
      data: { lastDeliveryAt: failedAt, lastDeliveryOk: false },
    });
    return true;
  });

  if (!recorded) return { status: "skipped" };

  if (failedPermanently) {
    console.error(
      `[agent-webhook] delivery failed after ${attemptCount} attempts (${result.statusCode ? `HTTP ${result.statusCode}` : "no response"})`,
    );
  } else {
    await queueAgentWebhookDelivery(
      delivery.id,
      Math.floor(nextAttemptAt.getTime() / 1000),
    ).catch((error) => {
      console.warn("[agent-webhook] retry queue publish failed; sweep will retry", error);
    });
  }

  const chat = typeof payload === "object" && payload !== null && !Array.isArray(payload)
    ? payload.chat
    : null;
  if (typeof chat === "object" && chat !== null && !Array.isArray(chat) &&
    typeof chat.messageId === "string" && chat.messageId.startsWith("ai-chat-alert:")) {
    try {
      const { reportError } = await import("@/lib/errors/reportError");
      await reportError({
        source: "handled",
        message: "AI Chat Manager alert webhook delivery failed",
        fingerprintKey: "ai-chat-alerts:webhook-delivery",
        extra: { attemptCount, statusCode: result.statusCode },
      });
    } catch {
      console.warn("[ai/chat/alerts] webhook error reporting failed");
    }
  }

  return {
    status: failedPermanently ? "failed" : "retrying",
    statusCode: result.statusCode,
    error: result.error,
  };
}

export async function sweepAgentWebhookDeliveries(limit = 100): Promise<number> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - PROCESSING_LEASE_MS);
  const retentionCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  await prisma.agentWebhookDelivery.deleteMany({
    where: {
      status: { in: ["delivered", "failed", "cancelled"] },
      createdAt: { lt: retentionCutoff },
    },
  });
  await prisma.agentWebhookDelivery.updateMany({
    where: { status: "processing", processingAt: { lt: staleBefore } },
    data: {
      status: "retrying",
      processingAt: null,
      nextAttemptAt: now,
      attemptCount: { increment: 1 },
    },
  });
  const exhausted = await prisma.agentWebhookDelivery.updateMany({
    where: {
      status: { in: ["pending", "retrying"] },
      attemptCount: { gte: AGENT_WEBHOOK_MAX_ATTEMPTS },
    },
    data: { status: "failed", processingAt: null },
  });
  for (let i = 0; i < exhausted.count; i++) {
    console.error("[agent-webhook] delivery failed after its worker stopped (no response)");
  }

  const due = await prisma.agentWebhookDelivery.findMany({
    where: {
      status: { in: ["pending", "retrying"] },
      nextAttemptAt: { lte: now },
    },
    select: { id: true },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
  });
  const results = await Promise.allSettled(
    due.map(({ id }) => queueAgentWebhookDelivery(id)),
  );
  return results.filter((result) => result.status === "fulfilled").length;
}
