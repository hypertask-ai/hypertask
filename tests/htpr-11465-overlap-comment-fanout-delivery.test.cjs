const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const flush = () => new Promise((resolve) => setImmediate(resolve));
const noop = async () => {};
const comment = { id: 501, text: "<p>Ship it.</p>", createdAt: new Date(0) };
const phones = [{ userId: 9, firebaseId: "phone-9" }];

function tracker() {
  const started = [];
  const pending = {};
  const track = (name) => (...args) => {
    started.push(name);
    pending[name] = { ...Promise.withResolvers(), args };
    return pending[name].promise;
  };
  const observe = (run) => {
    const state = { run, started, pending, settled: false };
    const settle = () => { state.settled = true; };
    run.then(settle, settle);
    return state;
  };
  return { track, observe };
}

function fanOut() {
  const { track, observe } = tracker();
  const delivered = [];
  const { fanOutCommentNotifications } = loadModule("src/utils/controllers/comments/commentFanout.ts", {
    "./commentNotifications": { resolveCommentRecipientUserIds: track("recipients"), createNotificationForComment: noop, processTaskReferencesFromCommentText: noop },
    "./prepareCommentNotifications": { prepareCommentNotifications: track("prepare") },
    "./deliverCommentNotifications": { deliverCommentNotifications: async (...args) => { delivered.push(args[6]); return null; } },
  });
  return Object.assign(observe(fanOutCommentNotifications({
    transactionResult: { comment, webhookDeliveryIds: [], boardWebhookDeliveryIds: [], resolvedDirectReplyUserId: 12, inboundCompleted: false, inboundProcessingStartedAt: null },
    task: { projectId: 15, userId: 7 }, creatorId: 6, creatorIdNum: 6, taskId: 99, ownerId: 7,
    currentUser: { id: 6 }, agentId: null, processTaskReferences: false,
    dependencies: {
      publishAgentWebhookDeliveries: noop, publishBoardWebhookDeliveries: noop,
      prisma: { drafts: { deleteMany: noop }, user: { findFirst: async () => ({ id: 6 }) } },
      getMentionedUserIdsFromCommentText: () => [], processMentionsFromCommentText: noop, idsToSendNotificationsTo: async () => [],
    },
  })), { delivered });
}

function deliver({ inbound = false } = {}) {
  const { track, observe } = tracker();
  const completed = [];
  const { deliverCommentNotifications } = loadModule("src/utils/controllers/comments/deliverCommentNotifications.ts", {
    "./commentNotifications": { sendCommentEmails: track("emails") },
  });
  return Object.assign(observe(deliverCommentNotifications({
    dependencies: {
      prisma: { subscribedDevices: { findMany: track("devices") } },
      sendDataOnlyFcm: track("push"),
      completeInboundEmailProcessing: async (...args) => { completed.push(args); },
    },
    task: { title: "Reply target", uniqueIndex: 99, projectId: 15 }, taskId: 99, creatorId: 6, currentUser: { id: 6 },
    inboundEmailId: inbound ? "received-1" : undefined,
    transactionResult: { comment, inboundProcessingStartedAt: inbound ? new Date(0) : null },
  }, null, null, new Set(), noop, noop, [9], new Set(), { id: 6 }, [9])), { completed });
}

test("fan-out overlaps preparation with recipient lookup and drains both on rejection", async () => {
  const success = fanOut();
  await flush();
  assert.deepEqual([...success.started].sort(), ["prepare", "recipients"]);
  success.pending.recipients.resolve([9]);
  await flush();
  assert.deepEqual(success.delivered, []);
  success.pending.prepare.resolve();
  assert.equal((await success.run).id, 501);
  assert.deepEqual(success.delivered, [[9, 12]]);
  for (const [failing, slow] of [["prepare", "recipients"], ["recipients", "prepare"]]) {
    const f = fanOut();
    const failure = new Error(failing);
    await flush();
    f.pending[failing].reject(failure);
    await flush();
    assert.equal(f.settled, false, failing);
    f.pending[slow].resolve([]);
    await assert.rejects(f.run, failure);
    assert.deepEqual(f.delivered, []);
  }
});

test("regular delivery overlaps device lookup with emails and never waits for push", async () => {
  const f = deliver();
  await flush();
  assert.deepEqual([...f.started].sort(), ["devices", "emails"]);
  f.pending.devices.resolve(phones);
  await flush();
  assert.deepEqual(f.pending.push.args[0], phones);
  assert.equal(f.settled, false);
  f.pending.emails.resolve();
  await f.run;
});

test("device lookup failures surface after emails settle and inbound emails still wait for push", async () => {
  const regular = deliver();
  const failure = new Error("devices down");
  regular.pending.devices.reject(failure);
  await flush();
  assert.equal(regular.settled, false);
  regular.pending.emails.resolve();
  await assert.rejects(regular.run, failure);
  assert.equal(regular.started.includes("push"), false);
  const inbound = deliver({ inbound: true });
  inbound.pending.devices.resolve(phones);
  await flush();
  assert.deepEqual(inbound.started, ["devices", "push"]);
  inbound.pending.push.resolve();
  await flush();
  assert.deepEqual(inbound.started, ["devices", "push", "emails"]);
  assert.deepEqual(inbound.completed, []);
  inbound.pending.emails.resolve();
  await inbound.run;
  assert.equal(inbound.completed.length, 1);
});
