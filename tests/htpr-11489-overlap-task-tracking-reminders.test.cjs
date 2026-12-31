const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const flush = () => new Promise((resolve) => setImmediate(resolve));
const remindAt = "2027-01-05T09:00:00.000Z";
const stateReads = ["follower", "star", "reminder"];
const writes = ["archive", "update", "notifications", "snooze"];
const cancels = ["cancelJob", "cancelRevision", "cancelLegacy"];

function fixture(gated = []) {
  const started = [];
  const gates = new Map();
  const step = (name, value = null) => () => {
    started.push(name);
    if (!gated.includes(name)) return Promise.resolve(value);
    return new Promise((resolve, reject) => {
      gates.set(name, { release: (next = value) => resolve(next), fail: () => reject(new Error(name)) });
    });
  };
  const row = (id) => ({ id, userId: 7, taskId: 42, status: "Normal" });
  const tx = {
    reminder: {
      findMany: async () => [row(1), row(2)],
      updateMany: step("archive"),
      update: step("update", row(1)),
    },
    notification: { updateMany: step("notifications") },
  };
  const db = {
    task: { findFirst: step("task", { id: 42, projectId: 15 }) },
    follower: { findFirst: step("follower", { id: 3 }) },
    savedContent: { findFirst: step("star") },
    reminder: { findFirst: step("reminder", { id: 1, remindAt: new Date(remindAt) }) },
    $transaction: (run) => run(tx),
  };
  const { setTaskTracking } = loadModule("src/lib/tasks/taskTracking.ts", {
    "@/lib/prisma": { default: db },
    "@/utils/controllers/followers/createFollowerService": {},
    "@/lib/taskCardActions/writeLocks": { withTaskReminderLock: (_tx, _taskId, run) => run() },
    "@/utils/controllers/tasks/assertTaskAccess": { taskAccessWhere: () => ({}) },
    "@/utils/controllers/reminders/revision": { nextReminderRevision: () => new Date(1) },
    "@/utils/controllers/tasks/myTasksSnooze": { syncMyTasksSnoozeFromReminder: step("snooze") },
    "@/lib/realtime/server": { broadcastInboxChange: step("broadcast") },
    "@/utils/controllers/reminders/inboxReminderJobs": {
      cancelInboxReminderJob: step("cancelJob"),
      cancelInboxReminderRevisionJob: step("cancelRevision"),
      cancelLegacyInboxReminderJobIfSafe: step("cancelLegacy"),
      scheduleInboxReminderJob: step("schedule"),
    },
  });
  const run = (action) => setTaskTracking({ action, taskId: 42, remindAt, currentUser: { id: 7 } });
  return { run, started, gates };
}

test("read starts the task and state lookups together and reports a missing task before a state failure", async () => {
  const f = fixture(["task", "star"]);
  const pending = f.run("read");
  await flush();
  assert.deepEqual(f.started, ["task", ...stateReads]);
  f.gates.get("star").fail();
  f.gates.get("task").release(null);
  assert.deepEqual(await pending, { status: 404, body: { message: "Task not found" } });
});

test("read reports a task lookup failure before a state failure, then a state failure alone", async () => {
  for (const [failing, expected] of [[["star", "task"], /^Error: task$/], [["star"], /^Error: star$/]]) {
    const f = fixture(failing);
    const rejected = assert.rejects(f.run("read"), expected);
    await flush();
    for (const name of failing) f.gates.get(name).fail();
    await rejected;
  }
});

test("remind overlaps its writes, then its cancels and state read, and schedules last", async () => {
  const f = fixture([...writes, ...cancels]);
  const pending = f.run("remind");
  await flush();
  assert.deepEqual(f.started, ["task", ...writes]);
  for (const name of writes) f.gates.get(name).release();
  await flush();
  assert.deepEqual(f.started.slice(5).sort(), [...cancels, ...stateReads].sort());
  f.gates.get("cancelJob").release();
  f.gates.get("cancelRevision").release();
  await flush();
  assert.equal(f.started.includes("schedule"), false);
  f.gates.get("cancelLegacy").release();
  const body = { taskId: 42, action: "remind", following: true, starred: false, remindAt, reminderId: 1 };
  assert.deepEqual(await pending, { status: 200, body });
  assert.deepEqual(f.started.slice(-2), ["schedule", "broadcast"]);
});

for (const [label, failing, unreached] of [
  ["the earliest failed write and never touches the queue", writes, [...cancels, "schedule", ...stateReads]],
  ["the earliest failed cancel and never schedules", cancels, ["schedule", "broadcast"]],
  ["a queue failure before a state failure", ["schedule", "star"], ["broadcast"]],
  ["a state failure after broadcasting the saved reminder", ["star"], []],
]) {
  test(`remind reports ${label}`, async () => {
    const f = fixture(failing);
    const rejected = assert.rejects(f.run("remind"), { message: failing[0] });
    await flush();
    for (const name of [...failing].reverse()) f.gates.get(name).fail();
    await rejected;
    assert.deepEqual(f.started.filter((name) => unreached.includes(name)), []);
    if (!unreached.includes("broadcast") && failing !== writes) assert.ok(f.started.includes("broadcast"));
  });
}
