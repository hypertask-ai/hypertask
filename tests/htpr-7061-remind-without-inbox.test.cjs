const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { stubFlags } = require("./helpers/flags.cjs");
const { stubModule: stubCached, reloadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
let entryId = 0;

function fixture({ access = true, muted = false, existing = false } = {}) {
  const rows = existing ? [{ id: 10, userId: 7, taskId: 99, projectId: 15, type: "Comment", status: "Normal", seen: true }] : [];
  const calls = { created: [], updated: [], flags: [], locks: 0, scheduled: [] };
  let saved;
  let now = new Date("2026-10-10T12:00:00Z");
  const remindAt = new Date("2026-10-10T12:04:00Z");
  const projectWhere = {
    AND: [
      { OR: [{ members: { some: { userId: 7, agentId: null } } }, { ownerId: 7 }] },
      { projectMutes: { none: { userId: 7 } } },
    ],
  };
  const database = {
    $transaction: async (callback) => callback(database),
    $executeRaw: async () => { calls.locks += 1; },
    $queryRaw: async (strings) => {
      assert.match(strings.join("?"), /r\."remindAt" <= now\(\)/);
      if (!saved || saved.status !== "Normal" || saved.remindAt > now) return [];
      saved.status = "Archive";
      return [{ ...saved }];
    },
    reminder: {
      findMany: async () => saved ? [saved] : [],
      create: async ({ data }) => (saved = { id: 1, status: "Normal", createdAt: now, ...data }),
      updateMany: async () => ({ count: 0 }),
    },
    notification: {
      updateMany: async ({ data }) => { for (const row of rows) Object.assign(row, data); },
      findMany: async ({ where }) => {
        assert.equal(where.userId, 7);
        assert.equal(where.taskId, 99);
        assert.equal(where.projectId, 15);
        assert.deepEqual(where.project, projectWhere);
        return access && !muted ? rows.slice(-1) : [];
      },
      update: async ({ where, data }) => {
        calls.updated.push({ where, data });
        Object.assign(rows.find((row) => row.id === where.id), data);
      },
      create: async ({ data }) => {
        calls.created.push(data);
        const row = { id: 11, agentId: null, fromAgentId: null, archivedAt: null, ...data };
        rows.push(row);
        return row;
      },
    },
    task: {
      findUnique: async () => ({ projectId: 15 }),
      findFirst: async ({ where, select }) => {
        assert.deepEqual(where, {
          id: 99,
          projectId: 15,
          status: { not: "Deleted" },
          project: projectWhere,
          notifications: {
            none: { userId: 7, agentId: null, status: { not: "Deleted" } },
          },
        });
        assert.deepEqual(select, { id: true });
        return access && !muted && rows.length === 0 ? { id: 99 } : null;
      },
    },
  };
  const stub = (relativePath, exports) => {
    stubCached({ after() {} }, path.join(root, relativePath), exports);
  };
  stub("src/lib/prisma.ts", { default: database });
  stub("src/lib/auth/getSessionUser.ts", { getSessionUser: async () => ({ userId: 7 }) });
  stub("src/lib/flags.ts", { HTPR_11137_DIGEST_REMINDER_FIX_FLAG: "htpr-11137-digest-reminder-fix", ...stubFlags({ "htpr-11137-digest-reminder-fix": true }) });
  stub("src/utils/controllers/tasks/assertTaskAccess.ts", { userCanAccessTask: async () => access });
  stub("src/utils/controllers/tasks/myTasksSnooze.ts", { syncMyTasksSnoozeFromReminder: async () => {} });
  stub("src/lib/taskCardActions/writeLocks.ts", {
    TASK_INBOX_REMINDER_LOCK_CLASS: 1_446_420_610,
    withTaskInboxWriteLock: async (_taskId, callback) => callback(database),
  });
  stub("src/utils/controllers/reminders/inboxReminderJobs.ts", {
    cancelInboxReminderJob: async () => {},
    cancelInboxReminderRevisionJob: async () => {},
    cancelLegacyInboxReminderJobIfSafe: async () => {},
    scheduleInboxReminderJob: async (reminder) => { calls.scheduled.push({ ...reminder }); },
  });
  stub("src/utils/controllers/notifications/creation-service/check-reminder_create-notification.ts", {
    default: async (_userId, _projectId, _taskId, payload) => database.notification.create({ data: payload }),
  });
  for (const relativePath of ["src/app/api/queues/inboxReminder/route.ts", "src/lib/api/task-writes/appRoute.ts", "src/utils/controllers/reminders/reminderBoard.ts", "src/utils/controllers/reminders/invokeReminder.ts"]) {
    reloadModule(relativePath);
  }
  const jiti = require("jiti")(path.join(root, `tests/jiti-remind-7061-${++entryId}.cjs`), {
    interopDefault: true,
    alias: { "@": path.join(root, "src") },
    cache: false,
  });
  const handler = jiti(path.join(root, "src/app/api/queues/inboxReminder/route.ts")).POST;
  const { invokeDueReminder } = jiti(path.join(root, "src/utils/controllers/reminders/invokeReminder.ts"));
  const { visibleUserInboxWhere } = jiti(path.join(root, "src/utils/controllers/notifications/visibleInboxScope.ts"));
  return {
    rows, calls, visibleScope: visibleUserInboxWhere(7),
    async schedule(extra = {}) {
      return handler(new Request("http://localhost/api/queues/inboxReminder", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ taskId: 99, userId: 7, projectId: 15, remindAt: remindAt.toISOString(), ...extra }),
      }));
    },
    fire: () => invokeDueReminder(calls.scheduled[0]),
    advance: () => { now = remindAt; },
    revokeAccess: () => { access = false; },
  };
}

test("ticket clock payload without remindTask creates a visible TaskReminder only at fire time", async () => {
  const f = fixture();
  assert.equal((await f.schedule()).status, 200);
  assert.equal(f.rows.length, 0);
  assert.equal(await f.fire(), "skipped");
  assert.equal(f.rows.length, 0);
  f.advance();
  assert.equal(await f.fire(), "invoked");
  assert.deepEqual(f.calls.created, [{ userId: 7, taskId: 99, projectId: 15, type: "TaskReminder", status: "Normal", fromUserId: 7, returnedFromReminders: true, seen: false }]);
  const row = f.rows[0];
  for (const key of ["status", "archivedAt", "userId", "agentId"]) {
    assert.equal(row[key], f.visibleScope[key], `new reminder matches Inbox scope: ${key}`);
  }
  assert.equal(f.visibleScope.NOT.type.in.includes(row.type), false, "self-created TaskReminder is not hidden");
  assert.equal(await f.fire(), "skipped");
  assert.equal(f.rows.length, 1);
  assert.equal(f.calls.locks, 4);
});

test("existing Inbox item restores unchanged without duplicates", async () => {
  const f = fixture({ existing: true });
  await f.schedule();
  assert.equal(f.rows[0].status, "Archive");
  f.advance();
  assert.equal(await f.fire(), "invoked");
  assert.equal(f.rows.length, 1);
  assert.equal(f.calls.created.length, 0);
  assert.deepEqual(f.calls.updated, [{ where: { id: 10 }, data: { status: "Normal", archivedAt: null, returnedFromReminders: true, seen: false } }]);
});

test("no ticket access rejects scheduling and creates nothing", async () => {
  const f = fixture({ access: false });
  assert.equal((await f.schedule()).status, 403);
  assert.equal(f.calls.scheduled.length, 0);
  assert.equal(f.calls.created.length, 0);
});

test("access revoked before delivery creates nothing", async () => {
  const f = fixture();
  await f.schedule();
  f.revokeAccess();
  f.advance();
  assert.equal(await f.fire(), "invoked");
  assert.equal(f.calls.created.length, 0);
});

test("muted board does not gain a reminder notification", async () => {
  const f = fixture({ muted: true });
  await f.schedule();
  f.advance();
  assert.equal(await f.fire(), "invoked");
  assert.equal(f.calls.created.length, 0);
});

test("legacy remindTask false notification is restored without a second item", async () => {
  const f = fixture();
  await f.schedule({ remindTask: false });
  assert.equal(f.rows.length, 1);
  assert.equal(f.rows[0].status, "Archive");
  f.advance();
  await f.fire();
  assert.equal(f.rows.length, 1);
  assert.equal(f.rows[0].status, "Normal");
  assert.equal(f.rows[0].type, "TaskReminder");
});
