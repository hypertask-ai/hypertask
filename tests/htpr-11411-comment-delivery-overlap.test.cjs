const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const processingAt = new Date("2026-12-29T09:00:00.000Z");
const comment = { id: 501, taskId: 99, text: "<p>Ship it.</p>" };
const phones = [{ userId: 9, firebaseId: "phone-9" }];

function delivery({ userIds, agentRun = false, inbound = false, fcm = async () => {}, emails = async () => {} }) {
  const calls = { devices: [], fcm: [], emails: [], completed: [], checkpoints: [] };
  const prisma = {
    subscribedDevices: { findMany: async (args) => { calls.devices.push(args); return phones; } },
    agentRunActivity: { updateMany: async ({ data }) => { calls.checkpoints.push(...Object.keys(data)); return { count: 1 }; } },
  };
  const { deliverCommentNotifications } = loadModule("src/utils/controllers/comments/deliverCommentNotifications.ts", {
    "./commentNotifications": {
      sendCommentEmails: (_dependencies, args) => { calls.emails.push(args); return emails(); },
    },
  });
  const context = {
    dependencies: {
      prisma,
      sendDataOnlyFcm: (...args) => { calls.fcm.push(args); return fcm(); },
      broadcastTaskComment: async () => {},
      completeInboundEmailProcessing: async (...args) => { calls.completed.push(args); },
    },
    task: { title: "Reply target", uniqueIndex: 99, projectId: 15 },
    taskId: 99,
    creatorId: 6,
    currentUser: { id: 6 },
    inboundEmailId: inbound ? "received-1" : undefined,
    agentRunActivity: agentRun ? { id: "run-1" } : undefined,
    transactionResult: { comment, inboundProcessingStartedAt: inbound ? processingAt : null },
  };
  const run = () => deliverCommentNotifications(
    context,
    agentRun ? { activityId: "run-1", processingAt } : null,
    agentRun ? { commentFcmAttemptedAt: null, commentEmailsAttemptedAt: null } : null,
    new Set(), async () => {}, async () => {}, [9], new Set(), { id: 6 }, userIds,
  );
  return { run, calls, prisma };
}

for (const agentRun of [false, true]) {
  const branch = agentRun ? "agent-run" : "regular";

  test(`${branch} delivery skips the device query without recipients`, async () => {
    const { run, calls } = delivery({ userIds: [], agentRun });
    await run();
    assert.deepEqual(calls.devices, []);
    assert.equal(calls.fcm.length, 1);
    assert.deepEqual(calls.fcm[0][0], []);
    assert.equal(calls.emails.length, 1);
    assert.equal(calls.checkpoints.includes("commentFcmAttemptedAt"), agentRun);
  });

  test(`${branch} delivery sends to the devices of its recipients`, async () => {
    const { run, calls } = delivery({ userIds: [9, 10], agentRun });
    await run();
    assert.deepEqual(calls.devices, [{ where: { userId: { in: [9, 10] } } }]);
    assert.deepEqual(calls.fcm[0].slice(0, 7), [phones, { id: 6 }, "Reply target", 99, 15, 6, comment]);
    assert.equal(calls.fcm[0][7]?.failOnError, agentRun ? true : undefined);
    assert.equal(calls.emails.length, 1);
  });
}

for (const slowest of ["fcm", "emails"]) {
  test(`inbound delivery overlaps push and email and completes only after ${slowest}`, async () => {
    const gates = { fcm: Promise.withResolvers(), emails: Promise.withResolvers() };
    const { run, calls, prisma } = delivery({
      userIds: [9], inbound: true, fcm: () => gates.fcm.promise, emails: () => gates.emails.promise,
    });
    const pending = run();
    await tick();
    assert.equal(calls.fcm.length, 1);
    assert.equal(calls.emails.length, 1);
    gates[slowest === "fcm" ? "emails" : "fcm"].resolve();
    await tick();
    assert.deepEqual(calls.completed, []);
    gates[slowest].resolve();
    await pending;
    assert.deepEqual(calls.completed, [[prisma, "received-1", 501, processingAt]]);
  });
}

test("inbound delivery surfaces a push failure without completing", async () => {
  const down = new Error("push down");
  const { run, calls } = delivery({ userIds: [9], inbound: true, fcm: async () => { throw down; } });
  await assert.rejects(run(), down);
  assert.deepEqual(calls.completed, []);
});

test("inbound delivery warns on an email failure and still completes", async (t) => {
  const down = new Error("email down");
  const warn = t.mock.method(console, "warn", () => {});
  const { run, calls } = delivery({ userIds: [9], inbound: true, emails: async () => { throw down; } });
  await run();
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [["[createCommentService] sendCommentEmails failed:", down]]);
  assert.equal(calls.completed.length, 1);
});
