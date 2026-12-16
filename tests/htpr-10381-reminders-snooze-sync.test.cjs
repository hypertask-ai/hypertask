const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const FUTURE = "2030-01-03T10:00:00.000Z";
const NOW = new Date("2030-01-01T10:00:00.000Z");

function matches(row, where = {}) {
  return Object.entries(where ?? {}).every(([key, value]) => {
    if (key === "project") return true;
    if (key === "AND") return value.every((part) => matches(row, part));
    if (key === "OR") return value.some((part) => matches(row, part));
    if (key === "NOT") return !matches(row, value);
    if (value && typeof value === "object" && !(value instanceof Date)) {
      if (Object.hasOwn(value, "not")) return row[key] !== value.not;
      if (Object.hasOwn(value, "in")) return value.in.includes(row[key]);
      if (Object.hasOwn(value, "notIn")) return !value.notIn.includes(row[key]);
      if (Object.hasOwn(value, "lte")) return row[key] != null && row[key] <= value.lte;
      return row[key] != null && matches(row[key], value);
    }
    return row[key] === value;
  });
}

function inboxReminderFixture() {
  const calls = { notificationWheres: [], sync: [], scheduled: [], queue: [], created: [] };
  const notifications = [
    { id: 1, userId: 7, agentId: null, taskId: 99, projectId: 15, type: "Comment", status: "Normal", archivedAt: null },
    { id: 2, userId: 7, agentId: "agent-1", taskId: 99, projectId: 15, type: "Mentioned", status: "Normal", archivedAt: null },
  ];
  const reminders = [];
  let nextNotificationId = 10;
  let nextReminderId = 1;
  const tx = {
    $executeRaw: async () => 1,
    reminder: {
      findMany: async ({ where }) => reminders.filter((row) => matches(row, where)),
      updateMany: async ({ where, data }) => {
        const found = reminders.filter((row) => matches(row, where));
        found.forEach((row) => Object.assign(row, data));
        return { count: found.length };
      },
      create: async ({ data }) => {
        const row = { id: nextReminderId++, status: "Normal", createdAt: NOW, ...data };
        reminders.push(row);
        return row;
      },
    },
    notification: {
      updateMany: async ({ where, data }) => {
        calls.notificationWheres.push(where);
        const found = notifications.filter((row) => matches(row, where));
        found.forEach((row) => Object.assign(row, data));
        return { count: found.length };
      },
      create: async ({ data }) => {
        calls.created.push(data);
        const row = { id: nextNotificationId++, agentId: null, archivedAt: null, seen: false, ...data };
        notifications.push(row);
        return row;
      },
    },
  };
  const queue = {
    cancelInboxReminderJob: async (...args) => calls.queue.push(["cancel", ...args]),
    cancelInboxReminderRevisionJob: async () => {},
    cancelLegacyInboxReminderJobIfSafe: async () => {},
    scheduleInboxReminderJob: async (reminder, runAt) => calls.scheduled.push({ reminder, runAt }),
  };
  const stubs = {
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true },
    "@/utils/controllers/tasks/myTasksSnooze": {
      syncMyTasksSnoozeFromReminder: async (args) => calls.sync.push(args),
    },
    "@/utils/controllers/reminders/revision": { nextReminderRevision: () => new Date("2030-02-01T00:00:00.000Z") },
    "@/utils/controllers/logs/quietPersonalLog": { logPersonal: async () => {} },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": {
      default: async () => { throw new Error("seed must not route through reminder check"); },
    },
    "./inboxQueue": queue,
  };
  const handler = loadModule("src/pages/api/queues/inboxReminder.ts", stubs).default;
  return { calls, notifications, reminders, tx, handler };
}

test("HTPR-10381: NewNotification reminder with remindTask false seeds one archived notice without firing or clearing snooze", async () => {
  const f = inboxReminderFixture();
  const response = {
    statusCode: 0,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await f.handler({
    headers: {},
    body: { taskId: 99, projectId: 15, userId: 7, remindAt: FUTURE, reminderOption: "NewNotification", remindTask: false },
  }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(f.reminders.length, 1);
  assert.equal(f.reminders[0].status, "Normal");
  assert.equal(f.reminders[0].invokeCondition, "NewNotification");
  assert.deepEqual(f.calls.sync.map((call) => call.snoozeUntil), [new Date(FUTURE)]);
  assert.deepEqual(f.calls.created, [{
    userId: 7,
    taskId: 99,
    projectId: 15,
    type: "TaskReminder",
    status: "Archive",
    fromUserId: 7,
  }]);
  assert.deepEqual(f.calls.notificationWheres, [{ userId: 7, taskId: 99, status: "Normal", agentId: null }]);
  assert.equal(f.notifications.find((row) => row.id === 1).status, "Archive");
  assert.equal(f.notifications.find((row) => row.id === 2).status, "Normal");
  assert.equal(f.notifications.filter((row) => row.type === "TaskReminder").length, 1);
  assert.equal(f.reminders[0].status, "Normal", "creating the seed must not archive the new reminder");
});

function invokeReminderFixture({ taskDeleted = false, snoozeUntil = null } = {}) {
  const calls = { taskWheres: [], notificationWheres: [], updated: [], sync: [], reminderClaims: [] };
  const notifications = [
    {
      id: 1, userId: 7, agentId: null, taskId: 99, projectId: 15, type: "TaskReminder",
      status: "Archive", archivedAt: new Date("2030-01-01T00:00:00.000Z"),
      returnedFromReminders: null, seen: true, createdAt: new Date("2030-01-01T00:00:00.000Z"),
    },
    {
      id: 2, userId: 7, agentId: "agent-1", taskId: 99, projectId: 15, type: "Mentioned",
      status: "Archive", archivedAt: new Date("2030-01-02T00:00:00.000Z"),
      returnedFromReminders: null, seen: false, createdAt: new Date("2030-01-02T00:00:00.000Z"),
    },
    {
      id: 3, userId: 7, agentId: null, taskId: 99, projectId: 15, type: "TaskReminder",
      status: "Deleted", archivedAt: null,
      returnedFromReminders: null, seen: true, createdAt: new Date("2030-01-02T12:00:00.000Z"),
    },
  ];
  const assignment = { userId: 7, taskId: 99, agentId: null, snoozeUntil };
  const tx = {
    task: {
      findFirst: async ({ where }) => {
        calls.taskWheres.push(where);
        if (where.status?.not === "Deleted") return taskDeleted ? null : { id: 99 };
        return null;
      },
    },
    reminder: {
      updateMany: async ({ where, data }) => {
        calls.reminderClaims.push({ where, data });
        return { count: 1 };
      },
    },
    notification: {
      findMany: async ({ where, orderBy, take }) => {
        calls.notificationWheres.push(where);
        const filtered = notifications.filter((row) => matches(row, where));
        if (orderBy?.createdAt === "desc") {
          filtered.sort((a, b) => b.createdAt - a.createdAt);
        }
        return filtered.slice(0, take ?? filtered.length);
      },
      update: async ({ where, data }) => {
        calls.updated.push({ where, data });
        const row = notifications.find((item) => item.id === where.id);
        Object.assign(row, data);
        return row;
      },
      create: async ({ data }) => {
        const row = { id: 99, ...data };
        notifications.push(row);
        return row;
      },
    },
    assignees: {
      findFirst: async () => assignment,
      updateMany: async ({ where, data }) => {
        if (!matches(assignment, where)) return { count: 0 };
        Object.assign(assignment, data);
        return { count: 1 };
      },
    },
  };
  const stubs = {
    "@/lib/prisma": { default: {} },
    "@/lib/taskCardActions/writeLocks": {
      TASK_INBOX_REMINDER_LOCK_CLASS: 1_446_420_610,
      withTaskInboxWriteLock: async (_taskId, run) => run(tx),
    },
    "@/utils/controllers/tasks/myTasksSnooze": {
      syncMyTasksSnoozeFromReminder: async (args) => {
        calls.sync.push(args);
        await tx.assignees.updateMany({
          where: {
            userId: args.userId,
            taskId: args.taskId,
            agentId: null,
            ...(args.snoozeUntilAtOrBefore && args.snoozeUntil === null
              ? { snoozeUntil: { lte: new Date(args.snoozeUntilAtOrBefore) } }
              : {}),
          },
          data: { snoozeUntil: null },
        });
      },
    },
  };
  const invokeReminder = loadModule("src/utils/controllers/reminders/invokeReminder.ts", stubs).default;
  return { calls, notifications, assignment, invokeReminder };
}

test("HTPR-10381: reminder restore ignores newer agent and Deleted notifications and restores only the human row", async () => {
  const f = invokeReminderFixture();
  const remindAt = new Date("2030-01-03T10:00:00.000Z");
  const result = await f.invokeReminder({
    id: 5, userId: 7, taskId: 99, projectId: 15,
    status: "Normal", invokeCondition: "DurationComplete",
    remindAt, updatedAt: new Date("2030-01-01T10:00:00.000Z"),
  });

  assert.equal(result, "invoked");
  assert.deepEqual(f.calls.taskWheres[0], { id: 99, status: { not: "Deleted" } });
  assert.equal(f.calls.notificationWheres[0].agentId, null);
  assert.deepEqual(f.calls.notificationWheres[0].status, { not: "Deleted" });
  assert.deepEqual(f.calls.updated.map(({ where }) => where.id), [1]);
  assert.equal(f.notifications.find((row) => row.id === 1).status, "Normal");
  assert.equal(f.notifications.find((row) => row.id === 1).archivedAt, null);
  assert.equal(f.notifications.find((row) => row.id === 1).returnedFromReminders, true);
  assert.equal(f.notifications.find((row) => row.id === 2).status, "Archive");
  assert.equal(f.notifications.find((row) => row.id === 3).status, "Deleted");
  assert.equal(f.calls.sync.length, 1);
  assert.equal(f.calls.sync[0].snoozeUntilAtOrBefore, remindAt);
});

test("HTPR-10381: reminder restore keeps a snooze that was extended beyond the reminder time", async () => {
  const extended = new Date("2030-01-04T10:00:00.000Z");
  const f = invokeReminderFixture({ snoozeUntil: extended });
  const remindAt = new Date("2030-01-03T10:00:00.000Z");
  await f.invokeReminder({
    id: 5, userId: 7, taskId: 99, projectId: 15,
    status: "Normal", invokeCondition: "DurationComplete",
    remindAt, updatedAt: new Date("2030-01-01T10:00:00.000Z"),
  });

  assert.equal(f.assignment.snoozeUntil, extended);
});

test("HTPR-10381: manual reminder invoke skips Deleted tasks without archiving or restoring anything", async () => {
  const f = invokeReminderFixture({ taskDeleted: true });
  const result = await f.invokeReminder({
    id: 5, userId: 7, taskId: 99, projectId: 15,
    status: "Normal", invokeCondition: "DurationComplete",
    remindAt: new Date("2030-01-03T10:00:00.000Z"),
    updatedAt: new Date("2030-01-01T10:00:00.000Z"),
  });

  assert.equal(result, "skipped");
  assert.deepEqual(f.calls.taskWheres[0], { id: 99, status: { not: "Deleted" } });
  assert.equal(f.calls.reminderClaims.length, 0);
  assert.equal(f.calls.updated.length, 0);
  assert.equal(f.calls.sync.length, 0);
});

test("HTPR-10381: getAll reminders excludes trashed tasks", async () => {
  const calls = {};
  const handler = loadModule("src/pages/api/reminders/getAll.ts", {
    "@/lib/prisma": {
      default: {
        reminder: {
          findMany: async (args) => {
            calls.query = args;
            return [];
          },
        },
      },
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/projects/getAllIncludes": {
      projectContentAccessWhere: () => ({ ownerId: 7 }),
    },
  }).default;
  const response = {
    statusCode: 0,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await handler({ headers: {} }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(calls.query.where.task, {
    status: { not: "Deleted" },
    project: { ownerId: 7 },
  });
});

const queueStub = {
  cancelInboxReminderJob: async (...args) => queueStub.calls.push(["cancel", ...args]),
  cancelInboxReminderRevisionJob: async (...args) => queueStub.calls.push(["cancelRevision", ...args]),
  cancelLegacyInboxReminderJobIfSafe: async (...args) => queueStub.calls.push(["cancelLegacy", ...args]),
  scheduleInboxReminderJob: async (...args) => queueStub.calls.push(["schedule", ...args]),
  calls: [],
};

function resetQueue() {
  queueStub.calls = [];
}

test("HTPR-10381: agent direct reply clears My Tasks snooze when it archives the reminder", async () => {
  resetQueue();
  const calls = {};
  const tx = {
    $queryRaw: async () => [{ id: 99 }],
    task: {
      findFirst: async () => ({
        id: 99, ticketNumber: 10381, projectId: 15,
        title: "Reminder task", updatedByUserIds: [],
      }),
    },
    comment: {
      create: async ({ data }) => ({ id: 501, text: data.text, createdAt: NOW }),
    },
    reminder: {
      updateMany: async (args) => {
        calls.reminderUpdate = args;
        return { count: 1 };
      },
    },
    notification: {
      create: async (args) => {
        calls.notificationCreate = args;
        return { id: 600, ...args.data };
      },
    },
    assignees: {
      updateMany: async (args) => {
        calls.assigneeUpdate = args;
        return { count: 1 };
      },
    },
  };
  const { persistComment } = loadModule("src/utils/controllers/comments/persistComment.ts", {
    "./agentCommentFanout": { findCommentWebhookAgentIds: async () => [] },
    "@/lib/prisma": { default: {} },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true },
    "@/pages/api/queues/inboxQueue": queueStub,
  });
  const dependencies = {
    prisma: { $transaction: async (run) => run(tx) },
    taskWriteAccessWhere: () => ({}),
    findInboundEmailReceipt: async () => null,
    requireInboundEmailComment: () => null,
    claimInboundEmailProcessing: async () => {},
    persistAgentRunActivity: async () => {},
    persistAgentRunSelection: async () => null,
    recordInboundEmailComment: async () => {},
    claimPendingAgentInvocation: async () => null,
    persistBoardWebhookEvents: async () => [],
    persistAgentWebhookEvents: async () => [],
    persistAgentTaskRunPromptWebhooks: async () => [],
    persistAgentWebhookEvent: async () => null,
    serializeAgentRun: () => ({}),
    persistAgentRunTriggerWebhooks: async () => [],
  };
  const params = {
    text: "Reply",
    creatorId: 7,
    taskId: 99,
    ownerId: 7,
    currentUser: { id: 7, displayName: "QA" },
    directReplyUserId: 7,
  };
  const result = await persistComment(dependencies, params, params.text, 7, 0, []);

  assert.equal(result.resolvedDirectReplyUserId, 7);
  assert.deepEqual(calls.assigneeUpdate, {
    where: { userId: 7, taskId: 99, agentId: null },
    data: { snoozeUntil: null },
  });
  assert.equal(calls.notificationCreate.data.returnedFromReminders, true);
});

test("HTPR-10381: moving a task out of Inbox clears My Tasks snooze when it archives a human reminder", async () => {
  resetQueue();
  const calls = {};
  const tx = {
    $queryRaw: async () => [{ projectId: 15 }],
    notification: {
      updateMany: async (args) => {
        calls.notificationUpdate = args;
        return { count: 1 };
      },
      findFirst: async () => null,
    },
    reminder: {
      updateMany: async (args) => {
        calls.reminderUpdate = args;
        return { count: 1 };
      },
    },
    assignees: {
      updateMany: async (args) => {
        calls.assigneeUpdate = args;
        return { count: 1 };
      },
    },
  };
  const { setTaskMovedToInboxState } = loadModule("src/lib/taskCardActions/inboxState.ts", {
    "./writeLocks": { withTaskInboxWriteLock: async (_taskId, run) => run(tx) },
    "@/lib/taskCardActions/writeLocks": { withTaskInboxWriteLock: async (_taskId, run) => run(tx) },
    "@/lib/realtime/server": { broadcastInboxChange: async () => {} },
    "@/lib/mcp/tasks/agentMutationFence": {
      lockTaskTeamScope: async () => {},
      TaskTeamScopeError: class extends Error {},
    },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": {
      default: async () => {},
    },
    "@/lib/prisma": { default: {} },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true },
    "@/pages/api/queues/inboxQueue": queueStub,
  });

  const active = await setTaskMovedToInboxState(
    { userId: 7, agentId: null, taskId: 99, projectId: 15 },
    false,
  );
  assert.equal(active, false);
  assert.equal(calls.reminderUpdate.data.status, "Archive");
  assert.deepEqual(calls.assigneeUpdate, {
    where: { userId: 7, taskId: 99, agentId: null },
    data: { snoozeUntil: null },
  });
});

function myTasksSnoozeFixture(initialReminders) {
  resetQueue();
  const calls = { lockTaskIds: [], reminderUpdateMany: [], reminderUpdate: null, reminderCreate: null, assigneeUpdate: null };
  const reminders = initialReminders.map((row) => ({ ...row }));
  const tx = {
    assignees: {
      updateMany: async ({ data }) => {
        calls.assigneeUpdate = data;
        return { count: 1 };
      },
    },
    reminder: {
      findMany: async () => reminders.map((row) => ({ ...row })),
      updateMany: async ({ where, data }) => {
        calls.reminderUpdateMany.push({ where, data });
        const found = reminders.filter((row) => matches(row, where));
        found.forEach((row) => Object.assign(row, data));
        return { count: found.length };
      },
      update: async ({ where, data }) => {
        calls.reminderUpdate = data;
        const row = reminders.find((item) => item.id === where.id);
        Object.assign(row, data);
        return { ...row };
      },
      create: async ({ data }) => {
        calls.reminderCreate = data;
        const row = { id: 2, status: "Normal", createdAt: NOW, ...data };
        reminders.push(row);
        return row;
      },
    },
  };
  const prisma = {
    assignees: { findFirst: async () => ({ id: 5, taskId: 99 }) },
    task: { findFirst: async () => ({ id: 99, projectId: 15 }) },
  };
  const { setMyTasksSnooze } = loadModule("src/utils/controllers/tasks/myTasksSnooze.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/taskCardActions/writeLocks": {
      TASK_INBOX_REMINDER_LOCK_CLASS: 1_446_420_610,
      withTaskInboxWriteLock: async (taskId, run) => {
        calls.lockTaskIds.push(taskId);
        return run(tx);
      },
    },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true },
    "@/utils/controllers/reminders/revision": {
      nextReminderRevision: () => new Date("2030-01-02T00:00:00.000Z"),
    },
    "@/pages/api/queues/inboxQueue": queueStub,
  });
  return { calls, reminders, setMyTasksSnooze };
}

test("HTPR-10381: unsnoozing in My Tasks locks the task, archives the zombie reminder and cancels its jobs", async () => {
  const oldRemindAt = new Date("2030-01-03T10:00:00.000Z");
  const f = myTasksSnoozeFixture([{
    id: 1, userId: 7, taskId: 99, projectId: 15, status: "Normal",
    invokeCondition: "DurationComplete", remindAt: oldRemindAt,
    updatedAt: new Date("2030-01-01T00:00:00.000Z"), createdAt: NOW,
  }]);

  const result = await f.setMyTasksSnooze({
    userId: 7, assignmentId: 5, snoozeUntil: null, now: NOW,
  });

  assert.equal(result.ok, true);
  assert.equal(result.snoozeUntil, null);
  assert.deepEqual(f.calls.lockTaskIds, [99]);
  assert.equal(f.calls.assigneeUpdate.snoozeUntil, null);
  assert.equal(f.reminders[0].status, "Archive");
  assert.ok(queueStub.calls.some(([kind, userId, taskId]) => kind === "cancel" && userId === 7 && taskId === 99));
  assert.ok(queueStub.calls.some(([kind, reminder]) => kind === "cancelRevision" && reminder.id === 1));
  assert.equal(queueStub.calls.some(([kind]) => kind === "schedule"), false);
});

test("HTPR-10381: extending a My Tasks snooze moves the active reminder and schedules the new time", async () => {
  const oldRemindAt = new Date("2030-01-03T10:00:00.000Z");
  const extended = new Date("2030-01-04T10:00:00.000Z");
  const f = myTasksSnoozeFixture([{
    id: 1, userId: 7, taskId: 99, projectId: 15, status: "Normal",
    invokeCondition: "DurationComplete", remindAt: oldRemindAt,
    updatedAt: new Date("2030-01-01T00:00:00.000Z"), createdAt: NOW,
  }]);

  const result = await f.setMyTasksSnooze({
    userId: 7, assignmentId: 5, snoozeUntil: extended.toISOString(), now: NOW,
  });

  assert.equal(result.ok, true);
  assert.equal(result.snoozeUntil, extended.toISOString());
  assert.deepEqual(f.calls.lockTaskIds, [99]);
  assert.equal(f.reminders.length, 1);
  assert.equal(f.reminders[0].remindAt.toISOString(), extended.toISOString());
  assert.equal(f.reminders[0].invokeCondition, "DurationComplete");
  const scheduled = queueStub.calls.find(([kind]) => kind === "schedule");
  assert.ok(scheduled);
  assert.equal(scheduled[1].id, 1);
  assert.equal(scheduled[2].toISOString(), extended.toISOString());
});
