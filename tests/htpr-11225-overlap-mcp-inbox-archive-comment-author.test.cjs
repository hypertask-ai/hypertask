const test = require('node:test')
const assert = require('node:assert/strict')
const { setImmediate: nextTurn } = require('node:timers/promises')
const { loadModule } = require('./helpers/loadModule.cjs')

function gatedCalls(outcomes = {}) {
  const started = []
  const { promise: gate, resolve: release } = Promise.withResolvers()
  const call = (name) => async () => {
    started.push(name)
    await gate
    if (outcomes[name] instanceof Error) throw outcomes[name]
    return outcomes[name]
  }
  return { started, release, call }
}

function archive(taskIds, outcomes) {
  const gated = gatedCalls({ selected: { count: 2 }, siblings: { count: 9 }, ...outcomes })
  const rows = taskIds.map((taskId, index) => ({ id: index + 1, taskId, projectId: 7 }))
  const writes = {}
  const broadcasts = []
  const { POST } = loadModule('src/lib/mcp/operations/inbox/archive/operation.ts', {
    'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
    '@/lib/planLimits': { isPlanLimitReachedError: () => false },
    '@/lib/mcp/auth': {},
    '@/lib/mcp/operationCrashReport': { reportMcpOperationCrash: () => {} },
    '@/lib/mcp/routeWrapper': {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
    },
    '@/lib/prisma': { default: {
      notification: {
        findMany: async () => rows,
        updateMany: (args) => {
          const name = args.where.id.in ? 'selected' : 'siblings'
          writes[name] = args
          return gated.call(name)()
        },
      },
      $transaction: async (run) => run({
        $executeRaw: async () => 1,
        notification: { findMany: async () => rows, updateMany: async () => ({ count: rows.length }) },
        reminder: { findMany: async () => [], create: async ({ data }) => ({ id: 1, ...data }) },
      }),
    } },
    '@/lib/realtime/server': { broadcastInboxChange: (...args) => broadcasts.push(args) },
    '@/lib/mcp/tasks/agentMutationFence': { lockTaskTeamScope: async () => {}, TaskTeamScopeError: class extends Error {} },
    '@/utils/controllers/notifications/boardAccess': { notificationBoardAccessWhere: () => ({}) },
    '@/utils/controllers/reminders/revision': { nextReminderRevision: () => new Date() },
    '@/utils/controllers/tasks/myTasksSnooze': { syncMyTasksSnoozeFromReminder: async () => {} },
    '@/utils/controllers/reminders/inboxReminderJobs': {
      cancelInboxReminderJob: gated.call('job'),
      cancelInboxReminderRevisionJob: gated.call('revision'),
      cancelLegacyInboxReminderJobIfSafe: gated.call('legacy'),
      scheduleInboxReminderJob: gated.call('schedule'),
    },
  })
  const post = (extra) => POST({ headers: new Headers(), json: async () => ({ notification_ids: rows.map(({ id }) => id), ...extra }) })
  return { ...gated, writes, broadcasts, post, snooze: () => post({ remind_at: new Date(Date.now() + 3_600_000).toISOString() }) }
}

test('snooze starts all three cancels together and schedules only after they finish', async () => {
  const f = archive([5])
  const pending = f.snooze()
  await nextTurn()
  assert.deepEqual([...f.started].sort(), ['job', 'legacy', 'revision'])
  f.release()
  const response = await pending
  assert.equal(response.status, 200)
  assert.equal((await response.json()).delivery_pending, false)
  assert.equal(f.started.at(-1), 'schedule')
})

test('a failed cancel still skips scheduling and falls back to the database sweep', async () => {
  const f = archive([5], { legacy: new Error('queue unavailable') })
  f.release()
  const response = await f.snooze()
  assert.equal(response.status, 202)
  assert.equal((await response.json()).delivery_mode, 'database_sweep')
  assert.ok(!f.started.includes('schedule'))
})

test('archive overlaps disjoint sibling and selected updates and counts only the selection', async () => {
  const f = archive([5, 5])
  const pending = f.post()
  await nextTurn()
  assert.deepEqual([...f.started].sort(), ['selected', 'siblings'])
  assert.equal(f.broadcasts.length, 0)
  f.release()
  assert.deepEqual(await (await pending).json(), { success: true, archived_count: 2 })
  assert.deepEqual(f.writes.siblings.where.taskId, { in: [5] })
  assert.deepEqual(f.writes.siblings.where.id, { notIn: [1, 2] })
  assert.deepEqual(f.writes.selected.where.id, { in: [1, 2] })
  assert.equal(f.broadcasts.length, 1)
})

test('archive skips the sibling update when no selected notification has a task', async () => {
  const f = archive([null, null])
  f.release()
  assert.equal((await f.post()).status, 200)
  assert.deepEqual(f.started, ['selected'])
})
