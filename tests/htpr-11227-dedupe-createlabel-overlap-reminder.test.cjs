const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { pagesHandlerForAppRoute } = require("./helpers/app-route-pages.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));

function createLabelWorld({ attaches = true } = {}) {
  const rows = [{ id: 1, taskId: 42, labelId: "old", label: { id: "old", value: "Bug" } }];
  const calls = { findMany: [], findFirst: 0, activities: [], webhooks: [] };
  const tx = {
    $queryRaw: async () => [{ id: 42, projectId: 15 }],
    label: {
      create: async ({ data }) => {
        const label = { id: "new", value: data.value };
        if (attaches) rows.push({ id: 2, taskId: data.task.create.taskId, labelId: label.id, label });
        return label;
      },
    },
    taskLabel: {
      findMany: async (args) => { calls.findMany.push(args); return [...rows]; },
      findFirst: async () => { calls.findFirst += 1; return rows.find((row) => row.labelId === "new") ?? null; },
    },
  };
  const handler = pagesHandlerForAppRoute(loadModule, "src/app/api/labels/createLabel/route.ts", {
    "@/lib/prisma": {
      default: {
        user: { findUnique: async () => ({ id: 6, displayName: "V" }) },
        label: { findFirst: async () => null },
        $transaction: async (run) => run(tx),
      },
    },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_req, run) => run(), prepareAgentScope: async () => {} },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/lib/mcp/tasks/services": { validateProjectMemberIds: async () => ({}) },
    "@/lib/ai/labelClassifier": { scheduleBackfillAiLabel: () => {} },
    "@/utils/controllers/activities/createLabelActivity": { default: async (args) => { calls.activities.push(args); } },
    "@/lib/agentWebhooks/outbox": {
      persistAgentTaskUpdatedWebhook: async (_tx, args) => { calls.webhooks.push(args); return []; },
      publishAgentWebhookDeliveries: async () => {},
    },
  });
  const create = async () => {
    const result = { status: 0, body: null };
    const response = {
      status(code) { result.status = code; return response; },
      setHeader() {},
      json(payload) { result.body = payload; return response; },
    };
    await handler({ method: "POST", headers: {}, body: { taskId: 42, projectId: 15, value: "New" } }, response);
    return result;
  };
  return { calls, rows, create };
}

test("createLabel reads task labels once and reports the labels before and after", async () => {
  const world = createLabelWorld();
  const result = await world.create();
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, world.rows);
  assert.deepEqual(world.calls.findMany, [{ where: { taskId: 42 }, include: { label: true }, relationLoadStrategy: "join" }]);
  assert.equal(world.calls.findFirst, 0);
  assert.deepEqual(world.calls.activities.map(({ toTaskLabel }) => toTaskLabel), [world.rows[1]]);
  assert.deepEqual(world.calls.webhooks.map(({ changes }) => changes), [{
    labels: {
      from: [{ id: "old", value: "Bug" }],
      to: [{ id: "old", value: "Bug" }, { id: "new", value: "New" }],
    },
  }]);
});

test("createLabel fails without side effects when the new label is not attached", async () => {
  const world = createLabelWorld({ attaches: false });
  const result = await world.create();
  assert.equal(result.status, 500);
  assert.deepEqual(result.body, { message: "Internal server error" });
  assert.deepEqual(world.calls.activities, []);
  assert.deepEqual(world.calls.webhooks, []);
});

const CANCELS = ["cancelInboxReminderJob", "cancelInboxReminderRevisionJob", "cancelLegacyInboxReminderJobIfSafe"];
const REMIND_AT = "2030-01-03T10:00:00.000Z";

function reminderWorld() {
  const previous = { id: 5, userId: 7, taskId: 99, projectId: 15, status: "Normal" };
  const saved = { ...previous, remindAt: REMIND_AT };
  const cancels = new Map();
  const scheduled = [];
  let markStarted;
  const allStarted = new Promise((resolve) => { markStarted = resolve; });
  const jobs = Object.fromEntries(CANCELS.map((name) => [name, (...args) => new Promise((resolve, reject) => {
    cancels.set(name, { args, resolve, reject });
    if (cancels.size === CANCELS.length) markStarted(true);
  })]));
  const tx = {
    $executeRaw: async () => 1,
    reminder: { findMany: async () => [previous], update: async () => saved },
    notification: { updateMany: async () => ({ count: 0 }) },
  };
  const { POST } = loadModule("src/app/api/queues/inboxReminder/route.ts", {
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } },
    "@/lib/flags": { HTPR_11137_DIGEST_REMINDER_FIX_FLAG: "htpr-11137-digest-reminder-fix", ...stubFlags({ "htpr-11137-digest-reminder-fix": false }) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true },
    "@/utils/controllers/tasks/myTasksSnooze": { syncMyTasksSnoozeFromReminder: async () => {} },
    "@/utils/controllers/reminders/revision": { nextReminderRevision: () => new Date("2030-02-01T00:00:00.000Z") },
    "@/utils/controllers/logs/quietPersonalLog": { logPersonal: async () => {} },
    "@/utils/controllers/reminders/inboxReminderJobs": {
      ...jobs,
      scheduleInboxReminderJob: async (...args) => { scheduled.push(args); },
    },
  });
  const remind = () => POST(new Request("http://localhost/api/queues/inboxReminder", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ taskId: 99, projectId: 15, userId: 7, remindAt: REMIND_AT }),
  }));
  const waitForCancels = async () => {
    let timer;
    const expired = new Promise((resolve) => { timer = setTimeout(() => resolve(false), 2000); });
    const started = await Promise.race([allStarted, expired]);
    clearTimeout(timer);
    assert.equal(started, true, `only started: ${[...cancels.keys()].join(", ")}`);
  };
  return { previous, saved, cancels, scheduled, remind, waitForCancels };
}

test("inboxReminder overlaps all cancels and schedules only after every one finishes", async () => {
  const world = reminderWorld();
  const pending = world.remind();
  await world.waitForCancels();
  assert.deepEqual(CANCELS.map((name) => world.cancels.get(name).args), [[7, 99], [world.previous], [7, 99]]);
  for (const name of CANCELS.slice(0, 2)) {
    world.cancels.get(name).resolve(true);
    await settle();
    assert.deepEqual(world.scheduled, []);
  }
  world.cancels.get(CANCELS[2]).resolve(true);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), world.saved);
  assert.deepEqual(world.scheduled, [[world.saved, new Date(REMIND_AT)]]);
});

test("inboxReminder does not schedule when a cancel fails", async () => {
  const world = reminderWorld();
  const pending = world.remind();
  await world.waitForCancels();
  world.cancels.get(CANCELS[0]).resolve(true);
  world.cancels.get(CANCELS[1]).reject(new Error("queue down"));
  world.cancels.get(CANCELS[2]).resolve(true);
  assert.equal((await pending).status, 500);
  assert.deepEqual(world.scheduled, []);
});
