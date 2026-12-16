const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const HYPER_AI = 332;

function loadDispatch() {
  const notifications = [];
  const pushes = [];
  const emails = [];
  const flagReads = [];
  const task = { id: 99, projectId: 7049, userId: 985, title: "Fixture", section: "Todo", uniqueIndex: 1 };
  const stubs = {
    "@/lib/prisma": { default: {
      task: { findUnique: async () => task },
      notification: { findMany: async () => [] },
      comment: { findMany: async () => [] },
      subscribedDevices: { findMany: async () => [] },
    } },
    "@/lib/flags": { isFeatureEnabled: async (key, userId) => {
      flagReads.push({ key, userId });
      return true;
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

for (const { name, senderId, agentId } of movers) {
  test(`a column move by ${name} creates no notice, push or email`, async () => {
    const { dispatch, notifications, pushes, emails, flagReads } = loadDispatch();
    assert.equal(await dispatch(senderId, "TaskMoved", 99, 7049, agentId), true);
    assert.deepEqual(notifications, []);
    assert.deepEqual(pushes, []);
    assert.deepEqual(emails, []);
    assert.deepEqual(flagReads, []);
  });
}

for (const type of ["TaskArchived", "TaskDueDate", "TaskUpdateDescription"]) {
  test(`${type} by a person still notifies`, async () => {
    const { dispatch, notifications, pushes, flagReads } = loadDispatch();
    assert.equal(await dispatch(6, type, 99, 7049), true);
    assert.deepEqual(notifications.map(({ userId, type: sent }) => [userId, sent]), [[985, type], [4037, type]]);
    assert.equal(pushes.length, 2);
    assert.deepEqual(flagReads, []);
  });
}
