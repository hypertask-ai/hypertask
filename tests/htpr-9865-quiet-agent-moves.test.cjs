const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const MOVES = "htpr-9865-quiet-agent-moves";
const HYPER_AI = 332;

function loadDispatch({ moves = true } = {}) {
  const notifications = [];
  const pushes = [];
  const emails = [];
  const flagReads = [];
  const task = { id: 99, projectId: 7049, userId: 985, title: "Fixture", section: "Todo", uniqueIndex: 1 };
  const flags = { [MOVES]: moves };
  const stubs = {
    "@/lib/prisma": { default: {
      task: { findUnique: async () => task },
      notification: { findMany: async () => [] },
      comment: { findMany: async () => [] },
      subscribedDevices: { findMany: async () => [] },
    } },
    "@/lib/flags": { isFeatureEnabled: async (key, userId) => {
      flagReads.push({ key, userId });
      const value = flags[key] ?? false;
      return typeof value === "function" ? value(userId) : value;
    } },
    "../IdsToSendNotificationsTo": { default: async () => [985, 4037] },
    "./check-reminder_create-notification": { default: async (_user, _project, _task, payload) => {
      notifications.push(payload);
      return { ...payload, fromUser: { displayName: "Actor" }, user: { email: "qa@example.test" } };
    } },
    "../../FCM": { sendDataNewCommentFCM: async (body) => pushes.push(body) },
    "../sendNotification": { sendEmailNotification: async (...args) => emails.push(args) },
    "../shouldNotify": { shouldNotify: async () => true },
  };
  const { default: dispatch } = loadModule("src/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove.ts", stubs);
  return { dispatch, notifications, pushes, emails, flagReads };
}

const movers = [
  { name: "a person", senderId: 6, agentId: undefined },
  { name: "a managed agent", senderId: 6, agentId: "runner" },
  { name: "Hyper AI without an agent id", senderId: HYPER_AI, agentId: null },
];
const notifiers = movers.filter(({ agentId }) => !agentId);

test("flag file registers an Everyone improvement flag", () => {
  const definition = loadModule(`src/lib/flags/definitions/${MOVES}.ts`);
  assert.equal(definition.HTPR_9865_QUIET_AGENT_MOVES_FLAG, MOVES);
  assert.equal(definition.default.key, MOVES);
  assert.equal(definition.default.kind, "improvement");
  assert.equal(definition.default.defaultMode, "EVERYONE");
  assert.equal(definition.default.releaseRisk.risk, "small");
  assert.equal(definition.default.releaseRisk.highRisk, undefined);
});

for (const { name, senderId, agentId } of movers) {
  test(`flag on: a column move by ${name} creates no notice, push or email`, async () => {
    const { dispatch, notifications, pushes, emails, flagReads } = loadDispatch();
    assert.equal(await dispatch(senderId, "TaskMoved", 99, 7049, agentId), true);
    assert.deepEqual(notifications, []);
    assert.deepEqual(pushes, []);
    assert.deepEqual(emails, []);
    assert.deepEqual(flagReads, [{ key: MOVES, userId: 985 }, { key: MOVES, userId: 4037 }]);
  });
}

for (const { name, senderId, agentId } of notifiers) {
  test(`flag off: a column move by ${name} notifies as before`, async () => {
    const { dispatch, notifications, pushes, emails } = loadDispatch({ moves: false });
    assert.equal(await dispatch(senderId, "TaskMoved", 99, 7049, agentId), true);
    assert.deepEqual(
      notifications.map(({ userId, fromUserId, type }) => [userId, fromUserId, type]),
      [[985, senderId, "TaskMoved"], [4037, senderId, "TaskMoved"]],
    );
    assert.equal(pushes.length, 2);
    assert.equal(emails.length, 2);
  });
}

test("flag is read per recipient: one person opting out does not silence another", async () => {
  const { dispatch, notifications, pushes, emails } = loadDispatch({ moves: (userId) => userId === 985 });
  assert.equal(await dispatch(HYPER_AI, "TaskMoved", 99, 7049, null), true);
  assert.deepEqual(notifications.map(({ userId }) => userId), [4037]);
  assert.equal(pushes.length, 1);
  assert.equal(emails.length, 1);
});

test("flag off: quiet agent updates permanently silence a managed agent's move", async () => {
  const { dispatch, notifications, flagReads } = loadDispatch({ moves: false });
  assert.equal(await dispatch(6, "TaskMoved", 99, 7049, "runner"), true);
  assert.deepEqual(notifications, []);
  assert.deepEqual(flagReads.map(({ key }) => key), [MOVES, MOVES]);
});

for (const type of ["TaskArchived", "TaskDueDate", "TaskUpdateDescription"]) {
  test(`flag on: ${type} by a person still notifies without reading the moves flag`, async () => {
    const { dispatch, notifications, pushes, flagReads } = loadDispatch();
    assert.equal(await dispatch(6, type, 99, 7049), true);
    assert.deepEqual(notifications.map(({ userId, type: sent }) => [userId, sent]), [[985, type], [4037, type]]);
    assert.equal(pushes.length, 2);
    assert.deepEqual(flagReads, []);
  });
}
