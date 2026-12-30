const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = async () => {};

function pushHarness({ readersError } = {}) {
  const events = [], sent = [];
  const query = (name, result, turns = 1) => async () => {
    events.push(`${name}:start`);
    for (let turn = 0; turn < turns; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    events.push(`${name}:end`);
    if (result instanceof Error) throw result;
    return result;
  };
  const fcm = loadModule("src/utils/controllers/FCM/index.ts", {
    "@/lib/prisma": { default: {
      userSetting: { findMany: query("preferences", [{ userId: 201 }, { userId: 202 }], 3) },
      notification: { findMany: async () => [] },
    } },
    "@/lib/access/canReadTaskNow": { filterTaskReadersNow: query("readers", readersError ?? [201]) },
    "@/utils/controllers/notifications/shouldNotify": { resolveNotificationChannelPreference: () => true },
    "@/lib/firebase-admin": { getFirebaseAdmin: () => ({}) },
    "firebase-admin/messaging": {
      getMessaging: () => ({ send: async ({ token }) => { sent.push(token); return "message-id"; } }),
    },
  });
  const comment = { id: 77, taskId: 1001, text: "Hello" };
  return {
    events, sent,
    sendComment: (devices, options) => fcm.sendDataOnlyFcm(devices, { displayName: "Alice" }, "Task", 1, 15, 100, comment, options),
    sendUpdate: (devices) => fcm.sendDataNewCommentFCM({
      devices, type: "TaskMoved", creatorId: 100, taskId: 1001, taskTitle: "Task",
      notificationTitle: "Task", notificationBody: "Moved", payload: {}, afterAppDomain: "detail",
    }),
  };
}

const device = (userId) => ({ id: userId, userId, firebaseId: `device-${userId}`, sendNotifications: true });
const overlapped = ["preferences:start", "readers:start", "readers:end", "preferences:end"];

test("comment push skips checks without candidates and overlaps them otherwise", async () => {
  const idle = pushHarness();
  await idle.sendComment([]);
  await idle.sendComment([null, device(100), device(201)], { deliveredDeviceIds: new Set(["device-201"]) });
  assert.deepEqual(idle.events, []);
  assert.deepEqual(idle.sent, []);

  const active = pushHarness();
  await active.sendComment([device(100), device(201), device(202)]);
  assert.deepEqual(active.events, overlapped);
  assert.deepEqual(active.sent, ["device-201"]);

  const failing = pushHarness({ readersError: new Error("Access unavailable") });
  await assert.rejects(failing.sendComment([device(201)]), /Access unavailable/);
  assert.deepEqual(failing.events, overlapped);
  assert.deepEqual(failing.sent, []);
});

test("task push skips checks without devices, overlaps them, and stays silent when access fails", async () => {
  const idle = pushHarness();
  await idle.sendUpdate([]);
  assert.deepEqual(idle.events, []);

  const active = pushHarness();
  await active.sendUpdate([device(201), device(202)]);
  assert.deepEqual(active.events, overlapped);
  assert.deepEqual(active.sent, ["device-201"]);

  const failing = pushHarness({ readersError: new Error("Access unavailable") });
  await failing.sendUpdate([device(201)]);
  assert.deepEqual(failing.events, overlapped);
  assert.deepEqual(failing.sent, []);
});

async function sendSlackMessage({ reads, upserted, counts = [1] }) {
  const calls = { reads: [], upserts: [], updates: [] };
  const { POST } = loadModule("src/app/api/slack/events/route.ts", {
    "@vercel/functions": { waitUntil: () => {} },
    "@/lib/prisma": { default: {
      slackInstall: { findUnique: async () => ({ id: "install-1", teamId: "team-1" }) },
      slackWatchedThread: {
        findUnique: async (args) => { calls.reads.push(args); return reads[calls.reads.length - 1]; },
        upsert: async (args) => { calls.upserts.push(args); return upserted; },
        updateMany: async (args) => { calls.updates.push(args); return { count: counts[calls.updates.length - 1] }; },
      },
      task: { findMany: async () => [{ id: 10, project: { teamId: "team-1" } }] },
    } },
    "@/lib/slack/signature": { verifySlackSignature: () => true },
    "@/lib/slack/rateLimit": { claimSlackActionCapacity: async () => true },
    "@/lib/slack/assistant": { saveSlackAssistantContext: noop },
    "@/lib/slack/uninstall": { deleteSlackInstallForRevocation: noop },
    "@/lib/slack/taskCreateIntent": { claimSlackEventOnce: async () => true, hasSlackCreateTaskIntent: () => false },
  });
  const event = { type: "message", channel_type: "channel", channel: "C1", user: "U1", ts: "2.0", text: "See HTPR-10" };
  const response = await POST(new Request("https://app.hypertask.ai/api/slack/events", {
    method: "POST", body: JSON.stringify({ type: "event_callback", event_id: "Ev1", team_id: "T1", event }),
  }));
  assert.equal(response.status, 200);
  for (const { select } of [...calls.reads, ...calls.upserts]) {
    assert.deepEqual(select, { id: true, matchedTaskIds: true, lastMessageTs: true });
  }
  return { reads: calls.reads.length, upserts: calls.upserts.length, writes: calls.updates.map(({ data }) => data.matchedTaskIds.set) };
}

const thread = (matchedTaskIds, lastMessageTs) => ({ id: "thread-1", matchedTaskIds, lastMessageTs });

for (const [label, input, expected] of [
  ["an unchanged thread", { reads: [thread([10], "2.0")] }, { reads: 1, upserts: 0, writes: [] }],
  ["a changed thread", { reads: [thread([7], "1.0")] }, { reads: 1, upserts: 0, writes: [[7, 10]] }],
  ["a new thread", { reads: [null], upserted: thread([10], "2.0") }, { reads: 1, upserts: 1, writes: [] }],
  ["a conflicting write", { reads: [thread([7], "1.0"), thread([7, 8], "1.5")], counts: [0, 1] }, { reads: 2, upserts: 0, writes: [[7, 10], [7, 8, 10]] }],
]) {
  test(`Slack event reads ${label} only as often as needed`, async () => {
    assert.deepEqual(await sendSlackMessage(input), expected);
  });
}
