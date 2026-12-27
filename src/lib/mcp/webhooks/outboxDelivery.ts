import { webhookCredentialAllows } from "@/lib/webhooks/credentialScope";
import { ACCESS_CHECK_UNAVAILABLE, resolveDeliveryAccess } from "@/lib/webhooks/deliveryAccess";
import type { Prisma } from '@prisma/client'
import prisma from '@/lib/prisma'
import { getProjectWhere } from '@/utils/controllers/projects/getAllIncludes'
import { postSignedWebhook } from './delivery'
import type { SignedWebhookResult } from './delivery'
import {
  BOARD_WEBHOOK_MAX_ATTEMPTS,
  BOARD_WEBHOOK_RETRY_DELAYS_SECONDS,
} from './events'
import { queueBoardWebhookDelivery } from './queue'

export { BOARD_WEBHOOK_MAX_ATTEMPTS } from './events'
const PROCESSING_LEASE_MS = 5 * 60 * 1000
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export function boardWebhookRetryDelaySeconds(
  attemptCount: number
): number | null {
  if (attemptCount >= BOARD_WEBHOOK_MAX_ATTEMPTS) return null
  return BOARD_WEBHOOK_RETRY_DELAYS_SECONDS[attemptCount] ?? null
}

export type BoardWebhookAttemptResult =
  | { status: 'skipped' }
  | { status: 'delivered'; statusCode: number }
  | {
      status: 'retrying' | 'failed'
      statusCode: number | null
      error: string | null
    }

type DeliveryClaim = {
  id: string
  subscriptionId: string
  attemptCount: number
  processingAt: Date
}

async function recordDelivered(
  tx: Prisma.TransactionClient,
  claim: DeliveryClaim,
  result: SignedWebhookResult
): Promise<void> {
  const deliveredAt = new Date()
  const attemptCount = claim.attemptCount + 1
  const owned = await tx.boardWebhookDelivery.updateMany({
    where: { id: claim.id, processingAt: claim.processingAt },
    data: {
      status: 'delivered',
      attemptCount,
      processingAt: null,
      lastAttemptAt: deliveredAt,
      statusCode: result.statusCode,
      error: null,
      deliveredAt,
    },
  })
  if (owned.count === 0) {
    const kept = await tx.boardWebhookDelivery.updateMany({
      where: { id: claim.id, status: { notIn: ['delivered', 'cancelled'] } },
      data: {
        status: 'delivered',
        processingAt: null,
        lastAttemptAt: deliveredAt,
        statusCode: result.statusCode,
        error: null,
        deliveredAt,
      },
    })
    if (kept.count === 0) return
  } else {
    await tx.boardWebhookAttempt.create({
      data: {
        deliveryId: claim.id,
        attemptNumber: attemptCount,
        statusCode: result.statusCode,
        durationMs: result.durationMs,
      },
    })
  }
  await tx.webhookSubscription.update({
    where: { id: claim.subscriptionId },
    data: { lastDeliveryAt: deliveredAt, lastDeliveryOk: true },
  })
}

type ClaimedBoardDelivery = Prisma.BoardWebhookDeliveryGetPayload<{
  include: { subscription: true }
}>

async function isBoardDeliveryAuthorized(delivery: ClaimedBoardDelivery): Promise<boolean> {
  const { subscription } = delivery
  if (!subscription.active) return false
  if (subscription.projectId != null) {
    if (subscription.createdById == null) return false
    const project = await prisma.project.findFirst({
      where: {
        id: subscription.projectId,
        OR: [
          getProjectWhere(subscription.createdById, subscription.agentId),
          ...(!subscription.agentId
            ? [{ team: { googleAccount: { userId: subscription.createdById } } }]
            : []),
        ],
      },
      select: { id: true },
    })
    if (!project) return false
    const payload = delivery.payload as { data?: { task?: { id?: number } } }
    const taskId = payload?.data?.task?.id
    if (taskId != null) {
      const task = await prisma.task.findFirst({
        where: { id: taskId, projectId: subscription.projectId },
        select: { id: true },
      })
      if (!task) return false
    }
  }
  return webhookCredentialAllows(subscription.agentId, delivery.payloadBody ?? delivery.payload, subscription)
}

export async function deliverBoardWebhook(
  deliveryId: string
): Promise<BoardWebhookAttemptResult> {
  const now = new Date()
  const staleBefore = new Date(now.getTime() - PROCESSING_LEASE_MS)
  const claimed = await prisma.boardWebhookDelivery.updateMany({
    where: {
      id: deliveryId,
      status: { in: ['pending', 'retrying'] },
      attemptCount: { lt: BOARD_WEBHOOK_MAX_ATTEMPTS },
      nextAttemptAt: { lte: now },
      OR: [{ processingAt: null }, { processingAt: { lt: staleBefore } }],
    },
    data: { status: 'processing', processingAt: now },
  })
  if (claimed.count === 0) return { status: 'skipped' }

  const delivery = await prisma.boardWebhookDelivery.findFirst({
    relationLoadStrategy: 'join',
    where: { id: deliveryId, processingAt: now },
    include: { subscription: true },
  })
  if (!delivery) return { status: 'skipped' }

  const access = await resolveDeliveryAccess(delivery.id, () => isBoardDeliveryAuthorized(delivery))
  if (access === 'denied') {
    await prisma.boardWebhookDelivery.updateMany({
      where: { id: delivery.id, processingAt: now },
      data: { status: 'cancelled', processingAt: null },
    })
    return { status: 'skipped' }
  }

  const result: SignedWebhookResult = access === 'unavailable'
    ? ACCESS_CHECK_UNAVAILABLE
    : await postSignedWebhook({
        url: delivery.subscription.url,
        secret: delivery.subscription.secret,
        event: delivery.event,
        deliveryId: delivery.id,
        body: delivery.payloadBody ?? JSON.stringify(delivery.payload),
      })
  const claim: DeliveryClaim = {
    id: delivery.id,
    subscriptionId: delivery.subscriptionId,
    attemptCount: delivery.attemptCount,
    processingAt: now,
  }

  if (result.ok) {
    await prisma.$transaction((tx) => recordDelivered(tx, claim, result))
    return { status: 'delivered', statusCode: result.statusCode! }
  }

  const attemptCount = claim.attemptCount + 1
  const nextDelay = boardWebhookRetryDelaySeconds(attemptCount)
  const failedPermanently = nextDelay == null
  const failedAt = new Date()
  const nextAttemptAt = new Date(failedAt.getTime() + (nextDelay ?? 0) * 1000)
  const recorded = await prisma.$transaction(async (tx) => {
    const fenced = await tx.boardWebhookDelivery.updateMany({
      where: { id: delivery.id, processingAt: now },
      data: {
        status: failedPermanently ? 'failed' : 'retrying',
        attemptCount,
        processingAt: null,
        lastAttemptAt: failedAt,
        nextAttemptAt,
        statusCode: result.statusCode,
        error: result.error,
      },
    })
    if (fenced.count === 0) return false
    await tx.boardWebhookAttempt.create({
      data: {
        deliveryId: delivery.id,
        attemptNumber: attemptCount,
        statusCode: result.statusCode,
        durationMs: result.durationMs,
        error: result.error,
      },
    })
    await tx.webhookSubscription.update({
      where: { id: delivery.subscriptionId },
      data: { lastDeliveryAt: failedAt, lastDeliveryOk: false },
    })
    return true
  })

  if (!recorded) return { status: 'skipped' }

  if (failedPermanently) {
    console.warn(
      `[board-webhook] delivery failed after ${attemptCount} attempts (${result.statusCode ? `HTTP ${result.statusCode}` : 'no response'})`
    )
  } else {
    await queueBoardWebhookDelivery(
      delivery.id,
      Math.floor(nextAttemptAt.getTime() / 1000)
    ).catch((error) => {
      console.warn(
        '[board-webhook] retry queue publish failed; sweep will retry',
        error
      )
    })
  }

  return {
    status: failedPermanently ? 'failed' : 'retrying',
    statusCode: result.statusCode,
    error: result.error,
  }
}

export async function sweepBoardWebhookDeliveries(limit = 100): Promise<number> {
  const now = new Date()
  const staleBefore = new Date(now.getTime() - PROCESSING_LEASE_MS)
  await prisma.boardWebhookDelivery.deleteMany({
    where: {
      status: { in: ['delivered', 'failed', 'cancelled'] },
      createdAt: { lt: new Date(now.getTime() - RETENTION_MS) },
    },
  })
  await prisma.boardWebhookDelivery.updateMany({
    where: { status: 'processing', processingAt: { lt: staleBefore } },
    data: {
      status: 'retrying',
      processingAt: null,
      nextAttemptAt: now,
      attemptCount: { increment: 1 },
    },
  })
  const exhausted = await prisma.boardWebhookDelivery.updateMany({
    where: {
      status: { in: ['pending', 'retrying'] },
      attemptCount: { gte: BOARD_WEBHOOK_MAX_ATTEMPTS },
    },
    data: { status: 'failed', processingAt: null },
  })
  for (let i = 0; i < exhausted.count; i++) {
    console.warn('[board-webhook] delivery failed after its worker stopped (no response)')
  }

  const due = await prisma.boardWebhookDelivery.findMany({
    where: {
      status: { in: ['pending', 'retrying'] },
      nextAttemptAt: { lte: now },
    },
    select: { id: true },
    orderBy: { nextAttemptAt: 'asc' },
    take: limit,
  })
  const results = await Promise.allSettled(
    due.map(({ id }) => queueBoardWebhookDelivery(id))
  )
  return results.filter((result) => result.status === 'fulfilled').length
}
