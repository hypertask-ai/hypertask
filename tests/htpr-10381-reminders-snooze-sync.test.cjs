const test = require("node:test"), assert = require("node:assert/strict"), { loadModule } = require("./helpers/loadModule.cjs");
const NOW = new Date("2030-01-01T10:00:00.000Z"), FUTURE = "2030-01-03T10:00:00.000Z";
const makeResponse = () => ({ statusCode: 0, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const makeQueue = () => { const q = { calls: [] }; for (const [name, kind] of [["cancelInboxReminderJob", "cancel"], ["cancelInboxReminderRevisionJob", "cancelRevision"], ["cancelLegacyInboxReminderJobIfSafe", "cancelLegacy"], ["scheduleInboxReminderJob", "schedule"]]) q[name] = async (...a) => q.calls.push([kind, ...a]); return q; };
function matches(row, where = {}) {
  return Object.entries(where ?? {}).every(([k, v]) => {
    if (k === "project") return true; if (k === "AND") return v.every((p) => matches(row, p)); if (k === "OR") return v.some((p) => matches(row, p)); if (k === "NOT") return !matches(row, v);
    if (v && typeof v === "object" && !(v instanceof Date)) { if ("not" in v) return row[k] !== v.not; if ("in" in v) return v.in.includes(row[k]); if ("notIn" in v) return !v.notIn.includes(row[k]); if ("lte" in v) return row[k] != null && row[k] <= v.lte; return row[k] != null && matches(row[k], v); }
    return row[k] === v;
  });
}
function inboxFixture() {
  const calls = { wheres: [], sync: [], created: [] }, reminders = [], notifications = [{ id: 1, userId: 7, agentId: null, taskId: 99, projectId: 15, type: "Comment", status: "Normal", archivedAt: null }, { id: 2, userId: 7, agentId: "agent-1", taskId: 99, projectId: 15, type: "Mentioned", status: "Normal", archivedAt: null }];
  let nid = 10, rid = 1;
  const tx = {
    $executeRaw: async () => 1, reminder: { findMany: async ({ where }) => reminders.filter((r) => matches(r, where)), updateMany: async ({ where, data }) => { const f = reminders.filter((r) => matches(r, where)); f.forEach((r) => Object.assign(r, data)); return { count: f.length }; }, create: async ({ data }) => { const r = { id: rid++, status: "Normal", createdAt: NOW, ...data }; reminders.push(r); return r; } },
    notification: { updateMany: async ({ where, data }) => { calls.wheres.push(where); const f = notifications.filter((r) => matches(r, where)); f.forEach((r) => Object.assign(r, data)); return { count: f.length }; }, create: async ({ data }) => { calls.created.push(data); const r = { id: nid++, agentId: null, archivedAt: null, seen: false, ...data }; notifications.push(r); return r; } },
  };
  const stubs = { "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } }, "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) }, "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true }, "@/utils/controllers/tasks/myTasksSnooze": { syncMyTasksSnoozeFromReminder: async (args) => calls.sync.push(args) }, "@/utils/controllers/reminders/revision": { nextReminderRevision: () => new Date("2030-02-01T00:00:00.000Z") }, "@/utils/controllers/logs/quietPersonalLog": { logPersonal: async () => {} }, "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: async () => { throw new Error("seed routed through reminder check"); } }, "./inboxQueue": makeQueue() };
  return { calls, notifications, reminders, handler: loadModule("src/pages/api/queues/inboxReminder.ts", stubs).default };
}
test("HTPR-10381: NewNotification remindTask false seeds archived notice without firing or clearing snooze", async () => {
  const f = inboxFixture(), res = makeResponse();
  await f.handler({ headers: {}, body: { taskId: 99, projectId: 15, userId: 7, remindAt: FUTURE, reminderOption: "NewNotification", remindTask: false } }, res);
  assert.equal(res.statusCode, 200); assert.equal(f.reminders.length, 1);
  assert.equal(f.reminders[0].status, "Normal"); assert.equal(f.reminders[0].invokeCondition, "NewNotification");
  assert.deepEqual(f.calls.sync.map((c) => c.snoozeUntil), [new Date(FUTURE)]);
  assert.deepEqual(f.calls.created, [{ userId: 7, taskId: 99, projectId: 15, type: "TaskReminder", status: "Archive", fromUserId: 7 }]);
  assert.deepEqual(f.calls.wheres, [{ userId: 7, taskId: 99, status: "Normal", agentId: null }]);
  assert.equal(f.notifications.find((r) => r.id === 1).status, "Archive"); assert.equal(f.notifications.find((r) => r.id === 2).status, "Normal");
  assert.equal(f.notifications.filter((r) => r.type === "TaskReminder").length, 1);
});
function invokeFixture({ taskDeleted = false, snoozeUntil = null } = {}) {
  const calls = { taskWheres: [], notificationWheres: [], updated: [], sync: [], claims: [] }, day = (n) => new Date(`2030-01-0${n}T00:00:00.000Z`);
  const notifications = [
    { id: 1, userId: 7, agentId: null, taskId: 99, projectId: 15, type: "TaskReminder", status: "Archive", archivedAt: day(1), returnedFromReminders: null, seen: true, createdAt: day(1) }, { id: 2, userId: 7, agentId: "agent-1", taskId: 99, projectId: 15, type: "Mentioned", status: "Archive", archivedAt: day(2), returnedFromReminders: null, seen: false, createdAt: day(2) },
    { id: 3, userId: 7, agentId: null, taskId: 99, projectId: 15, type: "TaskReminder", status: "Deleted", archivedAt: null, returnedFromReminders: null, seen: true, createdAt: new Date("2030-01-02T12:00:00.000Z") },
  ];
  const assignment = { userId: 7, taskId: 99, agentId: null, snoozeUntil };
  const tx = {
    task: { findFirst: async ({ where }) => { calls.taskWheres.push(where); return where.status?.not === "Deleted" && !taskDeleted ? { id: 99 } : null; } }, reminder: { updateMany: async (args) => { calls.claims.push(args); return { count: 1 }; } },
    notification: {
      findMany: async ({ where, orderBy, take }) => { calls.notificationWheres.push(where); const f = notifications.filter((r) => matches(r, where)); if (orderBy?.createdAt === "desc") f.sort((a, b) => b.createdAt - a.createdAt); return f.slice(0, take ?? f.length); }, update: async ({ where, data }) => { calls.updated.push({ where, data }); const r = notifications.find((i) => i.id === where.id); Object.assign(r, data); return r; }, create: async ({ data }) => { const r = { id: 99, ...data }; notifications.push(r); return r; },
    },
    assignees: { findFirst: async () => assignment, updateMany: async ({ where, data }) => { if (!matches(assignment, where)) return { count: 0 }; Object.assign(assignment, data); return { count: 1 }; } },
  };
  const stubs = { "@/lib/prisma": { default: {} }, "@/lib/taskCardActions/writeLocks": { TASK_INBOX_REMINDER_LOCK_CLASS: 1446420610, withTaskInboxWriteLock: async (_id, run) => run(tx) }, "@/utils/controllers/tasks/myTasksSnooze": { syncMyTasksSnoozeFromReminder: async (args) => { calls.sync.push(args); await tx.assignees.updateMany({ where: { userId: args.userId, taskId: args.taskId, agentId: null, ...(args.snoozeUntilAtOrBefore && args.snoozeUntil === null ? { snoozeUntil: { lte: new Date(args.snoozeUntilAtOrBefore) } } : {}) }, data: { snoozeUntil: null } }); } } };
  return { calls, notifications, assignment, invoke: loadModule("src/utils/controllers/reminders/invokeReminder.ts", stubs).default };
}
const reminder = { id: 5, userId: 7, taskId: 99, projectId: 15, status: "Normal", invokeCondition: "DurationComplete", remindAt: new Date(FUTURE), updatedAt: new Date("2030-01-01T10:00:00.000Z") };
test("HTPR-10381: reminder restore ignores newer agent and Deleted notifications and restores only the human row", async () => {
  const f = invokeFixture(); assert.equal(await f.invoke(reminder), "invoked");
  assert.deepEqual(f.calls.taskWheres[0], { id: 99, status: { not: "Deleted" } });
  assert.equal(f.calls.notificationWheres[0].agentId, null); assert.deepEqual(f.calls.notificationWheres[0].status, { not: "Deleted" });
  assert.deepEqual(f.calls.updated.map(({ where }) => where.id), [1]);
  const one = f.notifications.find((r) => r.id === 1);
  assert.equal(one.status, "Normal"); assert.equal(one.archivedAt, null); assert.equal(one.returnedFromReminders, true);
  assert.equal(f.notifications.find((r) => r.id === 2).status, "Archive"); assert.equal(f.notifications.find((r) => r.id === 3).status, "Deleted");
  assert.equal(f.calls.sync.length, 1); assert.equal(f.calls.sync[0].snoozeUntilAtOrBefore, reminder.remindAt);
});
test("HTPR-10381: reminder restore keeps snooze extended beyond reminder time and skips Deleted tasks", async () => {
  const extended = new Date("2030-01-04T10:00:00.000Z"), f = invokeFixture({ snoozeUntil: extended });
  await f.invoke(reminder); assert.equal(f.assignment.snoozeUntil, extended);
  const d = invokeFixture({ taskDeleted: true }); assert.equal(await d.invoke(reminder), "skipped");
  assert.deepEqual(d.calls.taskWheres[0], { id: 99, status: { not: "Deleted" } });
  assert.equal(d.calls.claims.length + d.calls.updated.length + d.calls.sync.length, 0);
});
test("HTPR-10381: getAll reminders excludes trashed tasks", async () => {
  const calls = {}, res = makeResponse();
  const handler = loadModule("src/pages/api/reminders/getAll.ts", { "@/lib/prisma": { default: { reminder: { findMany: async (args) => { calls.query = args; return []; } } } }, "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) }, "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({ ownerId: 7 }) } }).default;
  await handler({ headers: {} }, res); assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.query.where.task, { status: { not: "Deleted" }, project: { ownerId: 7 } });
});
test("HTPR-10381: agent direct reply clears My Tasks snooze when it archives the reminder", async () => {
  const calls = {}, tx = { $queryRaw: async () => [{ id: 99 }], task: { findFirst: async () => ({ id: 99, ticketNumber: 10381, projectId: 15, title: "Reminder task", updatedByUserIds: [] }) }, comment: { create: async ({ data }) => ({ id: 501, text: data.text, createdAt: NOW }) }, reminder: { updateMany: async (args) => { calls.reminderUpdate = args; return { count: 1 }; } }, notification: { create: async (args) => { calls.notificationCreate = args; return { id: 600, ...args.data }; } }, assignees: { updateMany: async (args) => { calls.assigneeUpdate = args; return { count: 1 }; } } };
  const { persistComment } = loadModule("src/utils/controllers/comments/persistComment.ts", { "./agentCommentFanout": { findCommentWebhookAgentIds: async () => [] }, "@/lib/prisma": { default: {} }, "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true }, "@/pages/api/queues/inboxQueue": makeQueue() });
  const deps = { prisma: { $transaction: async (run) => run(tx) }, taskWriteAccessWhere: () => ({}), findInboundEmailReceipt: async () => null, requireInboundEmailComment: () => null, claimInboundEmailProcessing: async () => {}, persistAgentRunActivity: async () => {}, persistAgentRunSelection: async () => null, recordInboundEmailComment: async () => {}, claimPendingAgentInvocation: async () => null, persistBoardWebhookEvents: async () => [], persistAgentWebhookEvents: async () => [], persistAgentTaskRunPromptWebhooks: async () => [], persistAgentWebhookEvent: async () => null, serializeAgentRun: () => ({}), persistAgentRunTriggerWebhooks: async () => [] };
  const p = { text: "Reply", creatorId: 7, taskId: 99, ownerId: 7, currentUser: { id: 7, displayName: "QA" }, directReplyUserId: 7 };
  const result = await persistComment(deps, p, p.text, 7, 0, []);
  assert.equal(result.resolvedDirectReplyUserId, 7);
  assert.deepEqual(calls.assigneeUpdate, { where: { userId: 7, taskId: 99, agentId: null }, data: { snoozeUntil: null } });
  assert.equal(calls.notificationCreate.data.returnedFromReminders, true);
});
test("HTPR-10381: moving a task out of Inbox clears My Tasks snooze when it archives a human reminder", async () => {
  const calls = {}, tx = { $queryRaw: async () => [{ projectId: 15 }], notification: { updateMany: async (args) => { calls.notificationUpdate = args; return { count: 1 }; }, findFirst: async () => null }, reminder: { updateMany: async (args) => { calls.reminderUpdate = args; return { count: 1 }; } }, assignees: { updateMany: async (args) => { calls.assigneeUpdate = args; return { count: 1 }; } } };
  const { setTaskMovedToInboxState } = loadModule("src/lib/taskCardActions/inboxState.ts", { "./writeLocks": { withTaskInboxWriteLock: async (_id, run) => run(tx) }, "@/lib/taskCardActions/writeLocks": { withTaskInboxWriteLock: async (_id, run) => run(tx) }, "@/lib/realtime/server": { broadcastInboxChange: async () => {} }, "@/lib/mcp/tasks/agentMutationFence": { lockTaskTeamScope: async () => {}, TaskTeamScopeError: class extends Error {} }, "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: async () => {} }, "@/lib/prisma": { default: {} }, "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true }, "@/pages/api/queues/inboxQueue": makeQueue() });
  assert.equal(await setTaskMovedToInboxState({ userId: 7, agentId: null, taskId: 99, projectId: 15 }, false), false);
  assert.equal(calls.reminderUpdate.data.status, "Archive");
  assert.deepEqual(calls.assigneeUpdate, { where: { userId: 7, taskId: 99, agentId: null }, data: { snoozeUntil: null } });
});
function snoozeFixture() {
  const calls = { lockTaskIds: [], assigneeUpdate: null }, queue = makeQueue(), reminders = [{ id: 1, userId: 7, taskId: 99, projectId: 15, status: "Normal", invokeCondition: "DurationComplete", remindAt: new Date(FUTURE), updatedAt: NOW, createdAt: NOW }];
  const tx = { assignees: { updateMany: async ({ data }) => { calls.assigneeUpdate = data; return { count: 1 }; } }, reminder: { findMany: async () => reminders.map((r) => ({ ...r })), updateMany: async ({ where, data }) => { const f = reminders.filter((r) => matches(r, where)); f.forEach((r) => Object.assign(r, data)); return { count: f.length }; }, update: async ({ where, data }) => { const r = reminders.find((i) => i.id === where.id); Object.assign(r, data); return { ...r }; }, create: async ({ data }) => { const r = { id: 2, status: "Normal", createdAt: NOW, ...data }; reminders.push(r); return r; } } };
  const stubs = { "@/lib/prisma": { default: { assignees: { findFirst: async () => ({ id: 5, taskId: 99 }) }, task: { findFirst: async () => ({ id: 99, projectId: 15 }) } } }, "@/lib/taskCardActions/writeLocks": { TASK_INBOX_REMINDER_LOCK_CLASS: 1446420610, withTaskInboxWriteLock: async (id, run) => { calls.lockTaskIds.push(id); return run(tx); } }, "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true }, "@/utils/controllers/reminders/revision": { nextReminderRevision: () => new Date("2030-01-02T00:00:00.000Z") }, "@/pages/api/queues/inboxQueue": queue };
  return { calls, reminders, queue, set: loadModule("src/utils/controllers/tasks/myTasksSnooze.ts", stubs).setMyTasksSnooze };
}
test("HTPR-10381: unsnoozing in My Tasks locks the task, archives the zombie reminder and cancels its jobs", async () => {
  const f = snoozeFixture(), result = await f.set({ userId: 7, assignmentId: 5, snoozeUntil: null, now: NOW });
  assert.equal(result.ok, true); assert.equal(result.snoozeUntil, null); assert.deepEqual(f.calls.lockTaskIds, [99]); assert.equal(f.calls.assigneeUpdate.snoozeUntil, null);
  assert.equal(f.reminders[0].status, "Archive"); assert.ok(f.queue.calls.some(([k, u, t]) => k === "cancel" && u === 7 && t === 99));
  assert.ok(f.queue.calls.some(([k, r]) => k === "cancelRevision" && r.id === 1)); assert.equal(f.queue.calls.some(([k]) => k === "schedule"), false);
});
test("HTPR-10381: extending a My Tasks snooze moves the active reminder and schedules the new time", async () => {
  const extended = new Date("2030-01-04T10:00:00.000Z"), f = snoozeFixture(), result = await f.set({ userId: 7, assignmentId: 5, snoozeUntil: extended.toISOString(), now: NOW });
  assert.equal(result.ok, true); assert.equal(result.snoozeUntil, extended.toISOString()); assert.deepEqual(f.calls.lockTaskIds, [99]);
  assert.equal(f.reminders.length, 1); assert.equal(f.reminders[0].remindAt.toISOString(), extended.toISOString());
  assert.equal(f.reminders[0].invokeCondition, "DurationComplete");
  const scheduled = f.queue.calls.find(([k]) => k === "schedule");
  assert.ok(scheduled); assert.equal(scheduled[1].id, 1); assert.equal(scheduled[2].toISOString(), extended.toISOString());
});
