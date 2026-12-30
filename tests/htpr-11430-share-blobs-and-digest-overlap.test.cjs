const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const FLAG = "htpr-11137-digest-reminder-fix";
const USER_ID = 7;
const TASK_ID = 99;
const SINCE = "2026-12-01T10:00:00.000Z";
const WATERMARK = new Date("2026-12-01T10:05:00.000Z");

test("shared board read leaves out rich description blobs at every task level", async () => {
  const calls = [];
  const { default: getProject } = loadModule("src/utils/controllers/share/getProject.ts", {
    "@/lib/prisma": {
      default: {
        invite: { findFirst: async () => ({ expired: false, projectId: 10, userId: USER_ID }) },
        project: { findFirst: async (args) => { calls.push(args); return { id: 10, tasks: [] }; } },
      },
    },
    "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (task) => task },
    "@/utils/helperFunctions/helperFunctions": { getCurrentProject: () => null },
    "@/utils/helperFunctions/Views/FilterHelperFunctions": {},
    "@/utils/helperFunctions/Views/SubtaskHelperFunction": {},
    "@/utils/helperFunctions/Views/EmptySectionsHelperFunction": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeProjectBoardFilters: (project) => project },
    "../projects/getAllIncludes": { getProjectViewBaseInclude: () => ({}) },
    "@/lib/savedViews/boardDefaultSubtasks": { boardDefaultShowsSubtasks: async () => false },
  });

  assert.equal((await getProject("share-1")).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].relationLoadStrategy, "join");
  const { tasks } = calls[0].include;
  const { subTasks, parentTask } = tasks.include;
  for (const read of [tasks, subTasks, parentTask, parentTask.include.subTasks]) {
    assert.deepEqual(read.omit, { descriptionJson: true });
  }
  assert.deepEqual(tasks.where, { status: "Normal" });
  assert.deepEqual(subTasks.where, { status: { not: "Deleted" } });
  assert.deepEqual(parentTask.include.subTasks.where, { status: { not: "Deleted" } });
});

function digestHarness({ flag = false, muted = false, blocked = false, rows = [], existing = null, gate } = {}) {
  const calls = { started: [], user: [], findMany: [], findFirst: [], cleared: [], sent: [], fallbacks: 0 };
  const guard = (name, value) => async () => {
    calls.started.push(name);
    await gate;
    return value;
  };
  const { default: handler } = loadModule("src/pages/api/queues/notificationDigestQueue.ts", {
    "@/lib/prisma": {
      default: {
        user: {
          findUnique: async (args) => {
            calls.user.push(args);
            return { email: "reader@example.test", displayName: "Reader", UserSetting: {} };
          },
        },
        task: { findUnique: async () => ({ title: "Ship it", projectId: 15, uniqueIndex: 1 }) },
        notification: {
          findMany: async (args) => { calls.findMany.push(args); return rows; },
          findFirst: async (args) => { calls.findFirst.push(args); return existing; },
        },
      },
    },
    "@/lib/flags": { HTPR_11137_DIGEST_REMINDER_FIX_FLAG: FLAG, ...stubFlags({ [FLAG]: flag }) },
    "@/lib/qstash": { withQstashSignature: (run) => run },
    "@/lib/access/canReadTaskNow": { canReadTaskNow: async () => true },
    "@/lib/auth/unverifiedEmailAccount": { accountNotificationsBlocked: guard("blocked", blocked) },
    "@/lib/email/sendEmail": { sendEmail: async (message) => { calls.sent.push(message); } },
    "@/lib/email/unsubscribe": { unsubscribeHeaders: () => ({}) },
    "@/lib/email/inboundReply": { createNotificationReplyAddress: () => "reply@example.test" },
    "@/utils/controllers/notifications/projectMute": { isTaskProjectMuted: guard("muted", muted) },
    "@/utils/controllers/notifications/shouldNotify": { resolveNotificationChannelPreference: () => true },
    "@/utils/controllers/notifications/emailTemplates": {
      renderDigestEmail: () => ({ subject: "digest", html: "digest" }),
      renderNotificationEmail: () => ({ subject: "single", html: "single" }),
    },
    "@/utils/controllers/notifications/digest": {
      clearDigestFallback: async () => {},
      clearDigestWindow: async (...args) => { calls.cleared.push(args); },
      getDigestFallback: async () => { calls.fallbacks += 1; return null; },
      getLastDigestedAt: guard("watermark", WATERMARK),
      releaseDigestWindow: async () => {},
      setLastDigestedAt: async () => true,
    },
  });
  const run = async () => {
    const res = {
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    await handler({ body: { userId: USER_ID, taskId: TASK_ID, since: SINCE } }, res);
    assert.equal(res.statusCode, 200);
    return res.body;
  };
  return { calls, run };
}

test("digest starts the mute, account and watermark reads together", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { calls, run } = digestHarness({ gate, existing: { id: 1 } });
  const pending = run();
  await nextTurn();
  const startedWhileBlocked = [...calls.started].sort();
  const readsWhileBlocked = calls.findMany.length;
  release();
  await pending;
  assert.deepEqual(startedWhileBlocked, ["blocked", "muted", "watermark"]);
  assert.equal(readsWhileBlocked, 0);
});

for (const flag of [false, true]) {
  test(`a muted board wins over an unverified account (release first=${flag})`, async () => {
    const cleared = flag ? [] : [[USER_ID, TASK_ID]];
    for (const [muted, blocked, reason] of [
      [true, true, "board muted"],
      [true, false, "board muted"],
      [false, true, "unverified account"],
    ]) {
      const { calls, run } = digestHarness({ flag, muted, blocked });
      assert.deepEqual(await run(), { ok: true, sent: false, reason });
      assert.deepEqual(calls.cleared, cleared);
      assert.equal(calls.findMany.length, 0);
      assert.equal(calls.sent.length, 0);
    }
  });
}

test("digest joins recipient and notification relations and reads from the watermark", async () => {
  const { calls, run } = digestHarness({
    rows: [{
      createdAt: new Date("2026-12-01T10:06:00.000Z"), type: "Comment", commentId: 1,
      fromUser: { displayName: "Alice" }, fromAgent: null, comment: { text: "Hello" },
    }],
  });
  assert.equal((await run()).sent, true);
  assert.equal(calls.sent.length, 1);
  assert.equal(calls.user[0].relationLoadStrategy, "join");
  assert.equal(calls.findMany[0].relationLoadStrategy, "join");
  assert.deepEqual(calls.findMany[0].where.createdAt, { gt: WATERMARK });
  assert.equal(calls.findFirst.length, 0);
});

for (const [existing, reason, fallbacks] of [[{ id: 1 }, "all read", 0], [null, "no notification row", 1]]) {
  test(`an empty digest reports "${reason}" from a single-row lookup`, async () => {
    const { calls, run } = digestHarness({ existing });
    assert.deepEqual(await run(), { ok: true, sent: false, reason });
    assert.equal(calls.findFirst.length, 1);
    assert.deepEqual(calls.findFirst[0], {
      where: { userId: USER_ID, taskId: TASK_ID, createdAt: { gt: WATERMARK } },
      select: { id: true },
    });
    assert.equal(calls.fallbacks, fallbacks);
  });
}
