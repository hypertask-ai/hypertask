const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const device = (id, userId) => ({ id, userId, user: { id: userId } });

function harness({ userIds = [1, 2], devices = [], spam = [], activities = [], createGate } = {}) {
  const calls = [];
  const created = [];
  const pushes = [];
  const load = (name, value) => async () => {
    calls.push(name);
    return value;
  };
  const { default: dispatch } = loadModule("src/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove.ts", {
    "@/lib/prisma": { default: {
      task: { findUnique: load("task", { id: 99, projectId: 15, userId: 1, title: "Fixture", status: "Archive", uniqueIndex: 4 }) },
      notification: {
        findMany: load("spam", spam),
        deleteMany: load("spam.delete", { count: spam.length }),
      },
      comment: { findMany: load("bounce", activities) },
      subscribedDevices: { findMany: load("devices", devices) },
    } },
    "../IdsToSendNotificationsTo": { default: load("recipients", userIds) },
    "./check-reminder_create-notification": { default: async (userId) => {
      created.push(userId);
      await createGate?.promise;
      return { userId, fromUser: { displayName: "Actor" } };
    } },
    "../../FCM": { sendDataNewCommentFCM: (body) => pushes.push(body) },
  });
  return { dispatch, calls, created, pushes };
}

for (const { name, type, agentId } of [
  { name: "human TaskMoved", type: "TaskMoved" },
  { name: "agent TaskMoved", type: "TaskMoved", agentId: "runner" },
  { name: "agent TaskUpdateDescription", type: "TaskUpdateDescription", agentId: "runner" },
  { name: "unsupported type", type: "TaskAssigned" },
]) {
  test(`${name} finishes without any database query`, async () => {
    const { dispatch, calls, created, pushes } = harness();
    assert.equal(await dispatch(6, type, 99, 15, agentId), true);
    assert.deepEqual(calls, []);
    assert.deepEqual(created, []);
    assert.deepEqual(pushes, []);
  });
}

test("a task with no recipients skips device, spam and bounce reads", async () => {
  const { dispatch, calls, created, pushes } = harness({ userIds: [] });
  assert.equal(await dispatch(6, "TaskArchived", 99, 15), true);
  assert.deepEqual(calls, ["task", "recipients"]);
  assert.deepEqual(created, []);
  assert.deepEqual(pushes, []);
});

test("archive starts device, spam and bounce reads before any resolves", async () => {
  const gates = { devices: deferred(), spam: deferred(), bounce: deferred() };
  const { dispatch, calls, created, pushes } = harness({
    devices: gates.devices.promise,
    spam: gates.spam.promise,
    activities: gates.bounce.promise,
  });
  const pending = dispatch(6, "TaskArchived", 99, 15);
  await settle();
  assert.deepEqual(calls.slice(2).sort(), ["bounce", "devices", "spam"]);
  assert.deepEqual(created, []);
  for (const gate of Object.values(gates)) gate.resolve([]);
  assert.equal(await pending, true);
  assert.deepEqual(created, [1, 2]);
  assert.equal(pushes.length, 2);
});

test("recipients are notified concurrently with unchanged push payloads", async () => {
  const createGate = deferred();
  const { dispatch, created, pushes } = harness({
    devices: [device("a", 1), device("b", 2), device("c", 1)],
    createGate,
  });
  const pending = dispatch(6, "TaskArchived", 99, 15);
  await settle();
  assert.deepEqual(created, [1, 2]);
  assert.deepEqual(pushes, []);
  createGate.resolve();
  assert.equal(await pending, true);
  const push = (userId, devices) => ({
    type: "TaskArchived",
    notificationTitle: 'Actor archived "Fixture"',
    notificationBody: '"Fixture" has been archived.',
    devices,
    payload: { userId, fromUser: { displayName: "Actor" } },
    taskId: 99,
    taskTitle: "Fixture",
    afterAppDomain: "detail/project-15/4",
  });
  assert.deepEqual(pushes, [
    push(1, [device("a", 1), device("c", 1)]),
    push(2, [device("b", 2)]),
  ]);
});

test("a large audience is written in bounded batches and reaches everyone", async () => {
  const createGate = deferred();
  const userIds = Array.from({ length: 12 }, (_, index) => index + 1);
  const { dispatch, created, pushes } = harness({ userIds, createGate });
  const pending = dispatch(6, "TaskArchived", 99, 15);
  await settle();
  assert.deepEqual(created, [1, 2, 3, 4, 5]);
  createGate.resolve();
  assert.equal(await pending, true);
  assert.deepEqual(created, userIds);
  assert.deepEqual(pushes.map(({ payload }) => payload.userId), userIds);
});

for (const [name, options] of [
  ["recent move spam", { spam: [{ id: "recent" }] }],
  ["an archive bounce", { activities: [{ activity: { type: "TaskArchive", data: { newStatus: "Archive" } } }] }],
]) {
  test(`${name} keeps inbox rows but suppresses pushes`, async () => {
    const { dispatch, created, pushes } = harness(options);
    assert.equal(await dispatch(6, "TaskArchived", 99, 15), true);
    assert.deepEqual(created, [1, 2]);
    assert.deepEqual(pushes, []);
  });
}
