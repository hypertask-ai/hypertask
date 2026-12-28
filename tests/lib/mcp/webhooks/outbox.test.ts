import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { persistBoardWebhookEvent, webhookPayloadHash } from '../../../../src/lib/mcp/webhooks/outbox'
import type { ProjectId, UserId } from '../../../../src/lib/ids'
import type { WebhookDelivery } from '../../../../src/lib/mcp/webhooks/events'
import { WEBHOOK_EVENT_DEFINITIONS } from '../../../../src/lib/mcp/webhooks/events'
import {
  BOARD_WEBHOOK_MAX_ATTEMPTS,
  boardWebhookRetryDelaySeconds,
} from '../../../../src/lib/mcp/webhooks/outboxDelivery'

type Row = {
  id: string
  subscriptionId: string
  event: string
  payload: any
  payloadBody: string
  payloadHash: string
}

function fakeTx(
  subscriptions: Array<{
    id: string
    events: string[]
    supportsUnassignedEvent?: boolean
  }>,
) {
  const rows: Row[] = []
  let lastWhere: any = null
  return {
    rows,
    get lastWhere() {
      return lastWhere
    },
    webhookSubscription: {
      findMany: async ({ where }: any) => {
        lastWhere = where
        const matches = (subscription: (typeof subscriptions)[number], filter: any) => {
          if (filter.events?.isEmpty) return subscription.events.length === 0
          if (filter.events?.has) return subscription.events.includes(filter.events.has)
          if (filter.supportsUnassignedEvent === false) {
            return subscription.supportsUnassignedEvent !== true
          }
          if (filter.AND) {
            return filter.AND.every((part: any) => matches(subscription, part))
          }
          return false
        }
        return subscriptions
          .filter((subscription) =>
            where.AND[0].OR.some((filter: any) => matches(subscription, filter)),
          )
          .map((subscription) => ({
            id: subscription.id,
            supportsUnassignedEvent:
              subscription.supportsUnassignedEvent ?? false,
          }))
      },
    },
    boardWebhookDelivery: {
      create: async ({ data }: any) => {
        rows.push(data)
        return data
      },
    },
  } as any
}

const escalation: WebhookDelivery = {
  event: 'task.escalated',
  data: {
    task: { id: 7, ticketNumber: 'HTPR-7', projectId: 15 as ProjectId, title: 'Stuck' },
    reason: 'blocked on infra',
    actor: { userId: 6 as UserId, agentId: null },
  },
}

test('board webhook outbox writes one durable row per matching subscription', async () => {
  const tx = fakeTx([
    { id: 'sub-all', events: [] },
    { id: 'sub-match', events: ['task.escalated'] },
  ])

  const ids = await persistBoardWebhookEvent(tx, 15 as ProjectId, escalation)

  assert.equal(ids.length, 2)
  assert.deepEqual(
    tx.rows.map((row: Row) => row.subscriptionId),
    ['sub-all', 'sub-match']
  )
  assert.deepEqual(
    tx.rows.map((row: Row) => row.id),
    ids
  )
  assert.deepEqual(
    tx.rows.map((row: Row) => row.payload.id),
    ids
  )
  assert.deepEqual(tx.lastWhere.AND[1].OR, [{ projectId: 15 }])
  assert.equal(tx.lastWhere.active, true)
  assert.equal(tx.rows[0].payloadBody, JSON.stringify(tx.rows[0].payload))
  assert.match(tx.rows[0].payloadHash, /^[a-f0-9]{64}$/)
})

test('board webhook outbox skips subscriptions that did not ask for the event', async () => {
  const tx = fakeTx([{ id: 'sub-other', events: ['comment.created'] }])

  const ids = await persistBoardWebhookEvent(tx, 15 as ProjectId, escalation)

  assert.deepEqual(ids, [])
  assert.equal(tx.rows.length, 0)
})

test('task.unassigned preserves legacy subscribers without duplicating new ones', async () => {
  const tx = fakeTx([
    { id: 'legacy-all', events: [] },
    { id: 'legacy-assigned', events: ['task.assigned'] },
    { id: 'new-all', events: [], supportsUnassignedEvent: true },
    {
      id: 'new-unassigned',
      events: ['task.assigned', 'task.unassigned'],
      supportsUnassignedEvent: true,
    },
    {
      id: 'new-assigned-only',
      events: ['task.assigned'],
      supportsUnassignedEvent: true,
    },
  ])
  const delivery: WebhookDelivery = {
    event: 'task.unassigned',
    data: {
      task: { id: 7, ticketNumber: 'HTPR-7', projectId: 15 as ProjectId, title: 'Stuck' },
      action: 'unassigned',
      assignee: { userId: 6 as UserId, agentId: null },
      actor: { userId: 6 as UserId, agentId: null },
    },
  }

  await persistBoardWebhookEvent(tx, 15 as ProjectId, delivery)

  assert.deepEqual(
    tx.rows.map((row: Row) => [row.subscriptionId, row.event]),
    [
      ['legacy-all', 'task.assigned'],
      ['legacy-assigned', 'task.assigned'],
      ['new-all', 'task.unassigned'],
      ['new-unassigned', 'task.unassigned'],
    ],
  )
  assert.deepEqual(tx.lastWhere.AND[1].OR, [
    { projectId: 15 },
    {
      projectId: null,
      team: { projects: { some: { id: 15 } } },
    },
  ])
})

test('webhook payload hashing rejects values without a JSON representation', () => {
  assert.throws(
    () => webhookPayloadHash(undefined),
    /Webhook payload must be JSON-serializable/,
  )
})

test('board webhook payload is the frozen public envelope', async () => {
  const tx = fakeTx([{ id: 'sub-all', events: [] }])

  const withExtras = {
    event: 'task.escalated',
    data: {
      task: {
        id: 7,
        ticketNumber: 'HTPR-7',
        projectId: 15,
        title: 'Stuck',
        internalNote: 'must not ship',
      },
      reason: 'blocked on infra',
      actor: { userId: 6, agentId: null },
    },
  } as unknown as WebhookDelivery
  await persistBoardWebhookEvent(tx, 15 as ProjectId, withExtras)

  const payload = tx.rows[0].payload
  assert.equal(payload.event, 'task.escalated')
  assert.deepEqual(Object.keys(payload.data.task), [
    'id',
    'ticketNumber',
    'projectId',
    'title',
  ])
  assert.equal(payload.data.reason, 'blocked on infra')
  assert.equal(typeof payload.deliveredAt, 'string')
})

test('board webhook retries use bounded exponential backoff', () => {
  assert.equal(boardWebhookRetryDelaySeconds(1), 30)
  assert.equal(boardWebhookRetryDelaySeconds(2), 2 * 60)
  assert.equal(boardWebhookRetryDelaySeconds(3), 5 * 60)
  assert.equal(boardWebhookRetryDelaySeconds(4), 10 * 60)
  assert.equal(boardWebhookRetryDelaySeconds(5), 30 * 60)
  assert.equal(boardWebhookRetryDelaySeconds(BOARD_WEBHOOK_MAX_ATTEMPTS), null)
})

test('a delivery contract change is visible: task.updated declares no priority', () => {
  const fields: Record<string, string | undefined> =
    WEBHOOK_EVENT_DEFINITIONS['task.updated'].dataFields
  assert.equal(fields['changes.priority'], undefined)
  assert.ok(fields['changes.status'])
  assert.ok(fields['changes.dueDate'])
})

test('task.created rows are written through the caller transaction, not the root client', async () => {
  const source = readFileSync(
    new URL('../../../../src/lib/mcp/webhooks/taskEvents.ts', import.meta.url),
    'utf8'
  )
  assert.ok(source.includes('const created = await createTask(tx)'))
  assert.ok(source.includes('persistTaskCreatedWebhook(\n      tx,'))
  assert.equal(source.includes("from '@/lib/prisma'"), false)
})
