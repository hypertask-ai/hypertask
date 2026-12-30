const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const { getProjectWhere } = loadModule("src/utils/controllers/projects/getAllIncludes.ts", { "@/lib/prisma": { default: {} } });

const FLAG = "htpr-11137-digest-reminder-fix";
const flagStub = (on) => ({ HTPR_11137_DIGEST_REMINDER_FIX_FLAG: FLAG, ...stubFlags({ [FLAG]: on }) });
const USER_ID = 7;
const TASK_ID = 99;

function response() {
  return {
    statusCode: 0,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function memoryRedis(state) {
  const values = new Map();
  return {
    async get(key) { return values.get(key) ?? null; },
    async set(key, value, ...options) {
      if (state.failWatermark && key.startsWith("notif:digest:last:")) throw new Error("watermark store down");
      if (options.includes("NX") && values.has(key)) return null;
      values.set(key, value);
      return "OK";
    },
    async del(key) { return values.delete(key) ? 1 : 0; },
    async eval(_script, _keyCount, key, releasedKey, since) {
      const claim = values.get(key);
      if (!claim || JSON.parse(claim).since !== since) return 0;
      values.set(releasedKey, claim);
      values.delete(key);
      return 1;
    },
  };
}

function digestHarness(t, { flag = true } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T10:00:00.000Z") });
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "warn", () => {});
  const state = { failWatermark: false, failedSends: 0, afterRelease: null, afterRead: null };
  const redis = memoryRedis(state);
  const rows = [], published = [], sent = [];
  const once = async (hook) => {
    const run = state[hook];
    state[hook] = null;
    await run?.();
  };
  const db = {
    user: { findUnique: async () => ({ email: "reader@example.test", displayName: "Reader", UserSetting: {} }) },
    task: { findUnique: async () => ({ title: "Ship it", projectId: 15, uniqueIndex: 1 }) },
    notification: {
      findMany: async ({ where }) => {
        const found = rows.filter((row) => row.createdAt > where.createdAt.gt);
        await once("afterRead");
        return found;
      },
      findFirst: async ({ where }) => rows.find((row) => row.createdAt > where.createdAt.gt) ?? null,
    },
  };
  const stubs = {
    "@/lib/prisma": { default: db },
    "@/lib/flags": flagStub(flag),
    "@/lib/redis": { getRedis: async () => redis },
    "@/lib/qstash": { withQstashSignature: (run) => run, publishJob: async (job) => { published.push(job); } },
    "@/lib/access/canReadTaskNow": { canReadTaskNow: async () => { await once("afterRelease"); return true; } },
    "@/lib/auth/unverifiedEmailAccount": { accountNotificationsBlocked: async () => false },
    "@/lib/email/sendEmail": {
      sendEmail: async (message) => {
        if (state.failedSends-- > 0) throw new Error("mail provider down");
        sent.push(message.html);
      },
    },
    "@/lib/email/unsubscribe": { unsubscribeHeaders: () => ({}) },
    "@/lib/email/inboundReply": { createNotificationReplyAddress: () => "reply@example.test" },
    "@/utils/controllers/notifications/projectMute": { isTaskProjectMuted: async () => false },
    "@/utils/controllers/notifications/shouldNotify": { resolveNotificationChannelPreference: () => true },
    "@/utils/controllers/notifications/emailTemplates": {
      renderDigestEmail: (_title, _link, events) => ({ subject: "digest", html: events.map((event) => event.commentText).join("|") }),
      renderNotificationEmail: (_type, body) => ({ subject: "single", html: `fallback:${body.commentText}` }),
    },
  };
  const cache = new Map();
  const handler = loadModule("src/pages/api/queues/notificationDigestQueue.ts", stubs, { cache }).default;
  const digest = loadModule("src/utils/controllers/notifications/digest.ts", stubs, { cache });
  const notify = async (text) => {
    t.mock.timers.tick(1000);
    const body = { recipient: "reader@example.test", sender: "Alice", commentText: text };
    await digest.enqueueDigest(USER_ID, TASK_ID, { type: "Comment", body });
  };
  return {
    state, published, sent, digest, notify,
    async event(text) {
      t.mock.timers.tick(1000);
      const commentId = rows.length + 1;
      rows.push({ createdAt: new Date(), type: "Comment", commentId, fromUser: { displayName: "Alice" }, fromAgent: null, comment: { text } });
      await notify(text);
    },
    async runJob(index) {
      const res = response();
      await handler({ body: published[index].body }, res);
      return res;
    },
  };
}

test("an event that lands after the digest read its rows opens a new window and is emailed", async (t) => {
  const h = digestHarness(t);
  await h.event("first");
  h.state.afterRead = () => h.event("late");
  assert.equal((await h.runJob(0)).body.sent, true);
  assert.deepEqual(h.sent, ["first"]);
  assert.equal(h.published.length, 2);
  assert.equal((await h.runJob(1)).body.sent, true);
  assert.deepEqual(h.sent, ["first", "late"]);
});

test("an event the digest already emailed is not emailed again by the window it opened", async (t) => {
  const h = digestHarness(t);
  await h.event("first");
  h.state.afterRelease = () => h.event("second");
  await h.runJob(0);
  assert.deepEqual(h.sent, ["first|second"]);
  assert.equal(h.published.length, 2);
  const res = await h.runJob(1);
  assert.equal(res.body.sent, false);
  assert.deepEqual(h.sent, ["first|second"]);
});

test("a retry after a failed fallback send still delivers it exactly once", async (t) => {
  const h = digestHarness(t);
  await h.notify("row was never saved");
  h.state.failedSends = 1;
  assert.equal((await h.runJob(0)).statusCode, 500);
  assert.deepEqual(h.sent, []);
  assert.equal((await h.runJob(0)).body.sent, true);
  assert.equal((await h.runJob(0)).body.sent, false);
  assert.deepEqual(h.sent, ["fallback:row was never saved"]);
});

test("a retried job leaves a newer window open", async (t) => {
  const h = digestHarness(t);
  await h.event("first");
  h.state.failedSends = 1;
  assert.equal((await h.runJob(0)).statusCode, 500);
  await h.event("second");
  assert.equal(h.published.length, 2);
  await h.runJob(0);
  await h.event("third");
  assert.equal(h.published.length, 2);
  await h.runJob(1);
  assert.deepEqual(h.sent, ["first|second", "third"]);
});

test("a watermark write failure is reported without sending the digest twice", async (t) => {
  const h = digestHarness(t);
  await h.event("first");
  h.state.failWatermark = true;
  assert.equal(await h.digest.setLastDigestedAt(USER_ID, TASK_ID, new Date()), false);
  const res = await h.runJob(0);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.sent, true);
  assert.equal(res.body.watermarkSaved, false);
  assert.deepEqual(h.sent, ["first"]);
});

test("switching the flag off restores one window that stays open until the digest is sent", async (t) => {
  const h = digestHarness(t, { flag: false });
  await h.event("first");
  h.state.afterRead = () => h.event("late");
  assert.equal((await h.runJob(0)).body.sent, true);
  assert.equal(h.published.length, 1);
  await h.notify("row was never saved");
  assert.equal(h.published.length, 2);
});

function reminderHarness({ task = { projectId: 15 }, active = [], agentId, flag = true } = {}) {
  const projectIds = [], taskReads = [];
  const record = ({ data }) => { projectIds.push(data.projectId); return { id: 1, ...data }; };
  const tx = {
    $executeRaw: async () => 1,
    reminder: { findMany: async () => active, create: async (args) => record(args), update: async (args) => record(args) },
    notification: { updateMany: async () => ({ count: 0 }), create: async (args) => record(args) },
  };
  const db = {
    task: { findUnique: async ({ where }) => { taskReads.push(where); return task; } },
    $transaction: async (run) => run(tx),
  };
  const handler = loadModule("src/app/api/queues/inboxReminder/route.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/flags": flagStub(flag),
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: USER_ID, agentId, teamScope: null }) },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true },
    "@/utils/controllers/tasks/myTasksSnooze": { syncMyTasksSnoozeFromReminder: async () => {} },
    "@/utils/controllers/reminders/revision": { nextReminderRevision: () => new Date("2030-02-01T00:00:00.000Z") },
    "@/utils/controllers/logs/quietPersonalLog": { logPersonal: async () => {} },
    "@/utils/controllers/reminders/inboxReminderJobs": {
      cancelInboxReminderJob: async () => {},
      cancelInboxReminderRevisionJob: async () => {},
      cancelLegacyInboxReminderJobIfSafe: async () => {},
      scheduleInboxReminderJob: async (reminder) => { projectIds.push(reminder.projectId); },
    },
  }).POST;
  return {
    projectIds, taskReads,
    schedule: (body) => handler(new Request("http://localhost/api/queues/inboxReminder", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ taskId: TASK_ID, remindAt: "2030-01-02T00:00:00.000Z", ...body }),
    })),
  };
}

const wrongBoard = { projectId: 999, remindTask: false };
for (const [label, active, body, stored] of [
  ["a new reminder ignores the board in the request", [], wrongBoard, [15, 15, 15]],
  ["a rescheduled reminder ignores the board in the request", [{ id: 1, status: "Normal" }], wrongBoard, [15, 15, 15]],
  ["a reminder needs no board in the request", [], {}, [15, 15]],
]) {
  test(`${label} and stores the task's own board`, async () => {
    const h = reminderHarness({ active });
    assert.equal((await h.schedule(body)).status, 200);
    assert.deepEqual(h.taskReads, [{ id: TASK_ID, project: getProjectWhere(USER_ID) }]);
    assert.deepEqual(h.projectIds, stored);
  });
}

test("a reminder on a task the caller cannot reach is refused", async () => {
  const h = reminderHarness({ task: null, agentId: "agent-1" });
  assert.equal((await h.schedule({})).status, 403);
  assert.deepEqual(h.taskReads, [{ id: TASK_ID, project: getProjectWhere(USER_ID, "agent-1") }]);
  assert.deepEqual(h.projectIds, []);
});

test("switching the flag off restores the board in the request", async () => {
  const h = reminderHarness({ flag: false });
  assert.equal((await h.schedule({})).status, 400);
  assert.equal((await h.schedule(wrongBoard)).status, 200);
  assert.deepEqual(h.taskReads, []);
  assert.deepEqual(h.projectIds, [999, 999, 999]);
});
