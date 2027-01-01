const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const remindAt = "2099-01-05T09:00:00.000Z";
const jobFields = ["id", "remindAt", "taskId", "updatedAt", "userId"];
const job = "notifications-for-user-7-task-42";

const project = (row, select) =>
  select ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])) : { ...row };

const reminderRow = (id, overrides = {}) => ({
  id,
  userId: 7,
  taskId: 42,
  projectId: 15,
  status: "Normal",
  invokeCondition: "DurationComplete",
  createdAt: new Date("2026-12-01T09:00:00.000Z"),
  updatedAt: new Date("2026-12-02T09:00:00.000Z"),
  remindAt: new Date("2026-12-03T09:00:00.000Z"),
  ...overrides,
});

function fixture({ reminders = [], stars = [] } = {}) {
  const returned = {};
  const cancelled = [];
  const scheduled = [];
  const record = (name, row, select) => {
    returned[name] = project(row, select);
    return returned[name];
  };
  const tx = {
    reminder: {
      findMany: async ({ select }) => {
        const rows = reminders.map((row) => project(row, select));
        returned.findMany = rows;
        return rows;
      },
      updateMany: async ({ where, data }) => {
        const rows = reminders.filter((row) => where.id.in.includes(row.id));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
      update: async ({ where, data, select }) => {
        const row = reminders.find((item) => item.id === where.id);
        Object.assign(row, data);
        return record("update", row, select);
      },
      create: async ({ data, select }) => {
        const row = reminderRow(100, data);
        reminders.push(row);
        return record("create", row, select);
      },
    },
    notification: { updateMany: async () => ({ count: 0 }) },
    savedContent: {
      findFirst: async () => stars[0] ?? null,
      create: async ({ data, select }) => {
        const row = { id: 5, createdAt: new Date(), ...data };
        stars.push(row);
        return record("star", row, select);
      },
    },
  };
  const db = {
    task: { findFirst: async () => ({ id: 42, projectId: 15 }) },
    follower: { findFirst: async () => null },
    savedContent: { findFirst: async () => stars[0] ?? null },
    reminder: {
      findFirst: async ({ where }) =>
        where.userId === 7 ? reminders.filter((row) => row.status === "Normal").at(-1) ?? null : null,
    },
    $transaction: (run) => run(tx),
  };
  const { setTaskTracking } = loadModule("src/lib/tasks/taskTracking.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/qstash": {
      cancelJobById: async (jobId) => { cancelled.push(jobId); },
      scheduleJobById: async (input) => { scheduled.push(input); },
    },
    "@/utils/controllers/followers/createFollowerService": {},
    "@/lib/taskCardActions/writeLocks": {
      withTaskReminderLock: (_tx, _taskId, run) => run(),
      withTaskStarWriteLock: (_taskId, run) => run(tx),
    },
    "@/utils/controllers/tasks/assertTaskAccess": { taskAccessWhere: () => ({}) },
    "@/utils/controllers/tasks/myTasksSnooze": { syncMyTasksSnoozeFromReminder: async () => {} },
    "@/lib/realtime/server": { broadcastInboxChange: async () => {} },
  });
  const run = (action) => setTaskTracking({ action, taskId: 42, remindAt, currentUser: { id: 7 } });
  return { run, returned, cancelled, scheduled, reminders, stars };
}

test("star returns only the new row id and still saves the full star", async () => {
  const f = fixture();
  const result = await f.run("star");
  assert.equal(result.body.starred, true);
  assert.deepEqual(f.returned.star, { id: 5 });
  const { taskId, userId, type, commentId, projectId } = f.stars[0];
  assert.deepEqual({ taskId, userId, type, commentId, projectId }, {
    taskId: 42, userId: 7, type: "Private", commentId: null, projectId: 15,
  });
});

test("remind moves the active reminder, archives the extra one and replaces the old job", async () => {
  const latest = new Date("2099-06-01T00:00:00.000Z");
  const previous = reminderRow(1);
  const previousRevision = previous.updatedAt.getTime();
  const f = fixture({
    reminders: [previous, reminderRow(2), reminderRow(3, { status: "Archive", createdAt: latest })],
  });
  const result = await f.run("remind");
  const revision = new Date(latest.getTime() + 1);

  assert.equal(result.status, 200);
  assert.equal(result.body.remindAt, remindAt);
  assert.equal(result.body.reminderId, 1);
  assert.deepEqual(f.reminders.map((row) => row.status), ["Normal", "Archive", "Archive"]);
  for (const row of f.returned.findMany) {
    assert.deepEqual(Object.keys(row).sort(), [...jobFields, "createdAt", "status"].sort());
  }
  assert.deepEqual(Object.keys(f.returned.update).sort(), jobFields);
  assert.ok(f.cancelled.includes(`${job}-revision-${previousRevision}`));
  assert.equal(f.scheduled.length, 1);
  assert.equal(f.scheduled[0].jobId, `${job}-revision-${revision.getTime()}`);
  assert.deepEqual(f.scheduled[0].body, {
    id: 1, userId: 7, taskId: 42, remindAt: new Date(remindAt), updatedAt: revision,
  });
});

test("remind creates a reminder whose job carries every field the queue claims by", async () => {
  const f = fixture();
  const result = await f.run("remind");
  const [created] = f.reminders;

  assert.equal(result.body.reminderId, 100);
  assert.equal(created.projectId, 15);
  assert.deepEqual(Object.keys(f.returned.create).sort(), jobFields);
  assert.equal(f.scheduled[0].jobId, `${job}-revision-${created.updatedAt.getTime()}`);
  assert.deepEqual(f.scheduled[0].body, {
    id: 100, userId: 7, taskId: 42, remindAt: new Date(remindAt), updatedAt: created.updatedAt,
  });
  assert.equal(f.cancelled.some((jobId) => jobId.includes("-revision-")), false);
});
