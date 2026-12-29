const test = require("node:test");
const assert = require("node:assert/strict");
const { asPagesHandler, loadModule } = require("./helpers/loadModule.cjs");

const CREATOR = 7;
const ASSIGNEE = 8;
const AGENT_OWNER = 9;
const JOB = { taskId: 42, projectId: 15 };

function overdueDatabase({ mutedUserIds = [] } = {}) {
  let committed = { notifiedAt: null, notifications: [] };
  const assignees = [
    { userId: ASSIGNEE, agentId: null },
    { userId: AGENT_OWNER, agentId: "agent-1" },
  ];
  const failures = { afterInserting: null };

  const clientFor = (state) => ({
    $queryRaw: async (sql, ...values) => {
      const text = sql.join("?");
      if (text.includes("SELECT id") && !text.includes('"dueDateNotifiedAt"')) return [];
      if (text.includes("SELECT id")) return state.notifiedAt ? [] : [{ id: JOB.taskId, projectId: JOB.projectId }];
      assert.match(text, /SET "dueDateNotifiedAt" = now\(\)/);
      assert.match(text, /"dueDateNotifiedAt" IS NULL/);
      assert.deepEqual(values, [JOB.taskId, JOB.projectId]);
      if (state.notifiedAt) return [];
      state.notifiedAt = new Date();
      return [{ userId: CREATOR }];
    },
    assignees: {
      findMany: async ({ where }) =>
        assignees.filter((row) => !("agentId" in where) || row.agentId === where.agentId),
    },
    projectMute: {
      findMany: async ({ where }) =>
        mutedUserIds.filter((id) => where.userId.in.includes(id)).map((userId) => ({ userId })),
    },
    notification: {
      findFirst: async () => null,
      createMany: async ({ data }) => {
        for (const row of data) {
          if (failures.afterInserting === 0) throw new Error("notification insert failed");
          state.notifications.push(row);
          if (failures.afterInserting !== null) failures.afterInserting -= 1;
        }
        return { count: data.length };
      },
    },
  });

  return {
    failures,
    committed: () => committed,
    client: {
      $transaction: async (run) => {
        const draft = structuredClone(committed);
        const result = await run(clientFor(draft));
        committed = draft;
        return result;
      },
      $queryRaw: (...args) => clientFor(committed).$queryRaw(...args),
      reminder: { findMany: async () => [] },
      chatSession: { findMany: async () => [] },
    },
  };
}

function loadInvokeDueDate(database) {
  const prismaStub = { "@/lib/prisma": { default: database.client } };
  return loadModule("src/utils/controllers/tasks/invokeDueDate.ts", {
    ...prismaStub,
    "@/utils/controllers/notifications/projectMute": loadModule(
      "src/utils/controllers/notifications/projectMute.ts",
      prismaStub,
    ),
  }).default;
}

function loadDueDateQueue(invokeDueDate) {
  const handler = asPagesHandler(loadModule("src/app/api/queues/duedateQueue/route.ts", {
    "@/lib/qstash": { withQstashSignatureAppRouter: (run) => run },
    "@/utils/controllers/tasks/invokeDueDate": { default: invokeDueDate },
  }));
  return async () => {
    const response = {};
    await handler({ body: JOB }, {
      status(code) { response.code = code; return this; },
      json(body) { response.body = body; return this; },
    });
    return response;
  };
}

function loadSweep(database, invokeDueDate) {
  const noop = async () => 0;
  const { default: handler } = loadModule("src/pages/api/queues/sweep.ts", {
    "@/lib/flags/modeCache": { withFeatureFlagSnapshot: (run) => run() },
    "@/lib/redis": { getRedis: async () => ({ set: async () => "OK", eval: async () => 1 }) },
    "@/lib/qstash": { withQstashSignature: (run) => run },
    "@/lib/prisma": { default: database.client },
    "@/utils/controllers/reminders/invokeReminder": { invokeDueReminder: noop },
    "@/utils/controllers/tasks/invokeDueDate": { default: invokeDueDate },
    "@/utils/controllers/tasks/invokeTaskDelete": { claimAndInvokeTaskDelete: noop, HARD_DELETE_PROCESSING_TIMEOUT_MINUTES: 10 },
    "@/utils/controllers/ai-chat/invokeChatSessionExpiry": { CHAT_SESSION_EXPIRY_DAYS: 30, recreateSessionIfEmpty: noop },
    "@/utils/controllers/tasks/sweepAutoArchive": { sweepAutoArchives: noop },
    "@/utils/controllers/tasks/sweepStaleNudges": { sweepStaleNudges: noop },
    "@/utils/controllers/tasks/sweepValentinWaitingOn": { sweepValentinWaitingOn: noop },
    "@/lib/cycleService": { sweepCycleRollovers: noop },
    "@/lib/agentWebhooks/delivery": { sweepAgentWebhookDeliveries: noop },
    "@/lib/agentWebhooks/taskCreatedRecovery": { sweepPendingAgentTaskCreatedWebhooks: noop },
    "@/lib/mcp/webhooks/outboxDelivery": { sweepBoardWebhookDeliveries: noop },
    "@/lib/agentRuns/service": { sweepExpiredAgentChatTurns: noop },
    "@/lib/googleCalendar/sync": { sweepGoogleCalendarConnections: noop },
  });
  return async () => {
    let summary;
    await handler({}, { status: () => ({ json: (body) => { summary = body; } }) });
    return summary;
  };
}

const notifiedUserIds = (database) => database.committed().notifications.map((row) => row.userId);

test("a queue retry after a failed notice insert delivers each overdue notice once", async (t) => {
  t.mock.method(console, "log", () => {});
  const database = overdueDatabase();
  const deliver = loadDueDateQueue(loadInvokeDueDate(database));

  database.failures.afterInserting = 1;
  assert.deepEqual(await deliver(), { code: 500, body: { ok: false } });
  assert.deepEqual(database.committed(), { notifiedAt: null, notifications: [] });

  database.failures.afterInserting = null;
  assert.deepEqual(await deliver(), { code: 200, body: { ok: true, result: "invoked" } });
  assert.ok(database.committed().notifiedAt);
  assert.deepEqual(notifiedUserIds(database), [CREATOR, ASSIGNEE]);

  assert.deepEqual(await deliver(), { code: 200, body: { ok: true, result: "skipped" } });
  assert.deepEqual(notifiedUserIds(database), [CREATOR, ASSIGNEE]);
});

test("the next sweep delivers the overdue notices a failed sweep could not", async (t) => {
  t.mock.method(console, "log", () => {});
  const database = overdueDatabase();
  const sweep = loadSweep(database, loadInvokeDueDate(database));

  database.failures.afterInserting = 1;
  assert.equal((await sweep()).dueDates, 0);
  assert.deepEqual(database.committed(), { notifiedAt: null, notifications: [] });

  database.failures.afterInserting = null;
  assert.equal((await sweep()).dueDates, 1);
  assert.deepEqual(notifiedUserIds(database), [CREATOR, ASSIGNEE]);

  assert.equal((await sweep()).dueDates, 0);
  assert.deepEqual(notifiedUserIds(database), [CREATOR, ASSIGNEE]);
});

test("the owner of an assigned agent gets no overdue notice of their own", async () => {
  const database = overdueDatabase();
  await loadInvokeDueDate(database)(JOB);
  assert.ok(!notifiedUserIds(database).includes(AGENT_OWNER));
});

test("an overdue ticket whose recipients all muted the board is still marked handled", async () => {
  const database = overdueDatabase({ mutedUserIds: [CREATOR, ASSIGNEE] });
  const invokeDueDate = loadInvokeDueDate(database);
  assert.equal(await invokeDueDate(JOB), "invoked");
  assert.ok(database.committed().notifiedAt);
  assert.deepEqual(database.committed().notifications, []);
  assert.equal(await invokeDueDate(JOB), "skipped");
});
