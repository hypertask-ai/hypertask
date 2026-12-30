const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

const NOW = new Date("2030-01-01T10:00:00.000Z");
const UNTIL = "2030-01-03T10:00:00.000Z";
const jobs = {
  cancelInboxReminderJob: async () => {},
  cancelInboxReminderRevisionJob: async () => {},
  cancelLegacyInboxReminderJobIfSafe: async () => {},
  scheduleInboxReminderJob: async () => {},
};
const revision = { nextReminderRevision: () => NOW };

test("inbox snooze loads reminders for all tasks once and overlaps each write with the My Tasks sync", async () => {
  const rows = [{ id: 1, taskId: 5, projectId: 7 }, { id: 2, taskId: 6, projectId: 8 }];
  const reads = [], archived = [], started = [];
  const gate = Promise.withResolvers();
  const tx = {
    $executeRaw: async () => 1,
    notification: { findMany: async () => rows, updateMany: async () => ({ count: 2 }) },
    reminder: {
      findMany: async (args) => {
        reads.push(args);
        return [{ id: 10, taskId: 6, status: "Normal" }, { id: 11, taskId: 6, status: "Normal" }];
      },
      updateMany: async ({ where }) => { archived.push(where); return { count: 1 }; },
      create: async ({ data }) => { started.push(`create ${data.taskId}`); await gate.promise; return { id: 12, ...data }; },
      update: async ({ where, data }) => { started.push(`update ${where.id}`); return { id: where.id, ...data }; },
    },
  };
  const { POST } = loadModule("src/lib/mcp/operations/inbox/archive/operation.ts", {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
    },
    "@/lib/prisma": { default: { notification: { findMany: async () => rows }, $transaction: async (run) => run(tx) } },
    "@/lib/realtime/server": { broadcastInboxChange: () => {} },
    "@/lib/mcp/tasks/agentMutationFence": { lockTaskTeamScope: async () => {}, TaskTeamScopeError: class extends Error {} },
    "@/utils/controllers/notifications/boardAccess": { notificationBoardAccessWhere: () => ({}) },
    "@/utils/controllers/reminders/revision": revision,
    "@/utils/controllers/tasks/myTasksSnooze": { syncMyTasksSnoozeFromReminder: async ({ taskId }) => { started.push(`sync ${taskId}`); } },
    "@/utils/controllers/reminders/inboxReminderJobs": jobs,
  });
  const pending = POST({
    headers: new Headers(),
    json: async () => ({ notification_ids: [1, 2], remind_at: new Date(Date.now() + 3_600_000).toISOString() }),
  });
  await nextTurn();
  assert.deepEqual(started, ["create 5", "sync 5"]);
  gate.resolve();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal((await response.json()).reminder_count, 2);
  assert.deepEqual(reads, [{ where: { userId: 6, taskId: { in: [5, 6] } }, orderBy: { id: "asc" } }]);
  assert.deepEqual(archived, [{ id: { in: [11] } }]);
  assert.deepEqual(started, ["create 5", "sync 5", "update 10", "sync 6"]);
});

function snooze({ update = async () => ({ count: 1 }), assignment = { id: 5, taskId: 99 }, task = { id: 99, projectId: 15 }, access = true } = {}) {
  const reads = [], locked = [], created = [];
  const assignmentGate = Promise.withResolvers(), reminderGate = Promise.withResolvers();
  const tx = {
    assignees: { updateMany: () => { locked.push("assignment"); return update(); } },
    reminder: {
      findMany: async () => { locked.push("reminders"); await reminderGate.promise; return []; },
      create: async ({ data }) => { created.push(data.taskId); return { id: 1, ...data }; },
    },
  };
  const { setMyTasksSnooze } = loadModule("src/utils/controllers/tasks/myTasksSnooze.ts", {
    "@/lib/prisma": { default: {
      assignees: { findFirst: async () => { reads.push("assignment"); await assignmentGate.promise; return assignment; } },
      task: { findFirst: async () => { reads.push("task"); return task; } },
    } },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => { reads.push("access"); return access; } },
    "@/lib/taskCardActions/writeLocks": { withTaskInboxWriteLock: async (_id, run) => run(tx) },
    "@/utils/controllers/reminders/revision": revision,
    "@/utils/controllers/reminders/inboxReminderJobs": jobs,
  }, { globals: { console: { error: () => {} } } });
  const pending = setMyTasksSnooze({ userId: 7, taskId: 99, snoozeUntil: UNTIL, now: NOW });
  return { reads, locked, created, assignmentGate, reminderGate, pending };
}

test("snoozing by task starts every read together and reports a missing assignment first", async () => {
  const f = snooze({ assignment: null, task: null, access: false });
  await nextTurn();
  assert.deepEqual([...f.reads].sort(), ["access", "assignment", "task"]);
  f.assignmentGate.resolve();
  assert.deepEqual(await f.pending, { ok: false, status: 404, error: "Assignment not found" });
  assert.deepEqual(f.locked, []);
});

for (const [label, update, status] of [
  ["saves the reminder", async () => ({ count: 1 }), undefined],
  ["reports a changed assignment", async () => ({ count: 0 }), 409],
  ["reports a failed assignment update", () => { throw new Error("update failed"); }, 500],
]) {
  test(`locked snooze overlaps the update and reminder read, waits for both and ${label}`, async () => {
    const f = snooze({ update });
    let settled = false;
    f.pending.then(() => { settled = true; });
    f.assignmentGate.resolve();
    await nextTurn();
    assert.deepEqual(f.locked, ["assignment", "reminders"]);
    assert.equal(settled, false);
    f.reminderGate.resolve();
    assert.equal((await f.pending).status, status);
    assert.deepEqual(f.created, status ? [] : [99]);
  });
}
