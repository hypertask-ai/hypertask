const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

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
      if (key === "htpr-9865-quiet-agent-moves") return false;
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

for (const type of ["TaskMoved", "TaskUpdateDescription"]) {
  test(`agent ${type}: quiet recipients receive no inbox, push or email`, async () => {
    const { dispatch, notifications, pushes, emails, flagReads } = loadDispatch();
    assert.equal(await dispatch(6, type, 99, 7049, "runner"), true);
    assert.deepEqual(notifications, []);
    assert.deepEqual(pushes, []);
    assert.deepEqual(emails, []);
    assert.deepEqual(flagReads, []);
  });

  test(`human ${type}: unchanged delivery without a flag read`, async () => {
    const { dispatch, notifications, pushes, flagReads } = loadDispatch();
    assert.equal(await dispatch(6, type, 99, 7049), true);
    assert.deepEqual(notifications.map(({ userId, fromAgentId, type }) => [userId, fromAgentId, type]), [[985, undefined, type], [4037, undefined, type]]);
    assert.equal(pushes.length, 2);
    assert.deepEqual(flagReads, []);
  });
}

for (const type of ["TaskArchived", "TaskDueDate"]) {
  test(`agent ${type}: unaffected by quiet moves and description edits`, async () => {
    const { dispatch, notifications, flagReads } = loadDispatch();
    assert.equal(await dispatch(6, type, 99, 7049, "runner"), true);
    assert.equal(notifications.length, 2);
    assert.deepEqual(flagReads, []);
  });
}
