const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const LOCK_CLASS = 1446420610;
const NOW = new Date("2030-01-01T10:00:00.000Z");
const plain = (value) => JSON.parse(JSON.stringify(value));

async function unarchive(notificationTaskIds, reminders) {
  const calls = { order: [], locks: [], reads: [], archived: [], syncs: [] };
  const tx = {
    $executeRaw: async (strings, ...values) => {
      calls.order.push("lock");
      calls.locks.push({ sql: strings.join("?"), values });
      return 1;
    },
    notification: {
      findMany: async () => notificationTaskIds.map((taskId) => ({ taskId })),
      updateMany: async () => {
        calls.order.push("restore");
        return { count: notificationTaskIds.length };
      },
    },
    reminder: {
      findMany: async (args) => { calls.reads.push(args); return reminders; },
      updateMany: async ({ where }) => { calls.archived.push(where); return { count: reminders.length }; },
    },
  };
  const { POST } = loadModule("src/lib/mcp/operations/inbox/unarchive/operation.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
    },
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } },
    "@/lib/realtime/server": { broadcastInboxChange: async () => {} },
    "@/lib/taskCardActions/writeLocks": { TASK_INBOX_REMINDER_LOCK_CLASS: LOCK_CLASS },
    "@/utils/controllers/notifications/boardAccess": { notificationBoardAccessWhere: () => ({}) },
    "@/utils/controllers/reminders/revision": { nextReminderRevision: () => NOW },
    "@/utils/controllers/tasks/myTasksSnooze": {
      syncMyTasksSnoozeFromReminder: async ({ client, ...args }) => {
        assert.equal(client, tx);
        calls.syncs.push(args);
      },
    },
  });
  const response = await POST({
    headers: new Headers(),
    json: async () => ({ notification_ids: notificationTaskIds.map((_, index) => index + 1) }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).unarchived_count, notificationTaskIds.length);
  return calls;
}

test("unarchiving across three tasks takes every lock, reminder read and snooze clear in one query each", async () => {
  const calls = await unarchive([30, 4, null, 100, 4], [
    { id: 1, taskId: 100 },
    { id: 2, taskId: 4 },
    { id: 3, taskId: 100 },
    { id: 4, taskId: 30 },
  ]);
  assert.deepEqual(calls.order, ["lock", "restore"]);
  assert.deepEqual(plain(calls.locks), [{
    sql: "SELECT pg_advisory_xact_lock(?::int, task_id) FROM unnest(?::int[]) AS task_id",
    values: [LOCK_CLASS, [4, 30, 100]],
  }]);
  assert.deepEqual(plain(calls.reads), [{
    where: { userId: 6, taskId: { in: [4, 30, 100] }, status: "Normal" },
    select: { id: true, taskId: true, createdAt: true, updatedAt: true, remindAt: true },
  }]);
  assert.deepEqual(plain(calls.archived), [{ id: { in: [1, 2, 3, 4] } }]);
  assert.deepEqual(plain(calls.syncs), [{ userId: 6, taskIds: [100, 4, 30], snoozeUntil: null }]);
});

test("unarchiving one task keeps the single-task lock", async () => {
  const calls = await unarchive([11], [{ id: 1, taskId: 11 }]);
  assert.deepEqual(plain(calls.locks), [{
    sql: "SELECT pg_advisory_xact_lock(?::int, ?::int)",
    values: [LOCK_CLASS, 11],
  }]);
  assert.deepEqual(plain(calls.syncs), [{ userId: 6, taskIds: [11], snoozeUntil: null }]);
});

test("unarchiving notifications without tasks takes no lock", async () => {
  const calls = await unarchive([null], []);
  assert.deepEqual(calls.order, ["restore"]);
  assert.deepEqual(calls.reads, []);
});

async function syncSnooze(args) {
  const writes = [];
  const { syncMyTasksSnoozeFromReminder } = loadModule("src/utils/controllers/tasks/myTasksSnooze.ts", {
    "@/lib/prisma": { default: {} },
    "@/lib/taskCardActions/writeLocks": {},
    "@/utils/controllers/tasks/assertTaskAccess": {},
    "@/utils/controllers/reminders/revision": {},
    "@/utils/controllers/reminders/inboxReminderJobs": {},
  });
  const client = { assignees: { updateMany: async (write) => { writes.push(write); return { count: 1 }; } } };
  await syncMyTasksSnoozeFromReminder({ userId: 6, snoozeUntil: null, client, ...args });
  return plain(writes);
}

test("snooze sync clears several tasks with one deduplicated update", async () => {
  assert.deepEqual(await syncSnooze({ taskIds: [5, 9, 5, 7] }), [
    { where: { userId: 6, taskId: { in: [5, 9, 7] }, agentId: null }, data: { snoozeUntil: null } },
  ]);
});

test("snooze sync keeps the single-task filter and skips an empty batch", async () => {
  const single = [{ where: { userId: 6, taskId: 5, agentId: null }, data: { snoozeUntil: null } }];
  assert.deepEqual(await syncSnooze({ taskId: 5 }), single);
  assert.deepEqual(await syncSnooze({ taskIds: [5, 5] }), single);
  assert.deepEqual(await syncSnooze({ taskIds: [] }), []);
});
