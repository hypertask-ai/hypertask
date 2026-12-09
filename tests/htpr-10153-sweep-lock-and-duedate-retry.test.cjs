const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const LOCK = "sweep:lock";
const SKIP_DELETED_FLAG = "htpr-9896-skip-deleted-reminders";
const RELEASE_SCRIPT = 'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end';

function memoryRedis() {
  const values = new Map();
  const sets = [];
  const releases = [];
  return {
    values,
    sets,
    releases,
    async set(key, value, ...options) {
      sets.push({ key, value, options });
      if (options.includes("NX") && values.has(key)) return null;
      values.set(key, value);
      return "OK";
    },
    async get(key) {
      return values.has(key) ? values.get(key) : null;
    },
    async del(key) {
      return values.delete(key) ? 1 : 0;
    },
    async eval(script, keyCount, key, token) {
      assert.equal(keyCount, 1);
      assert.equal(script, RELEASE_SCRIPT);
      releases.push({ key, token });
      if (values.get(key) !== token) return 0;
      values.delete(key);
      return 1;
    },
  };
}

function harness(t, { redis = memoryRedis(), dueDateRows = [], notify = async () => {}, onAutoArchive } = {}) {
  t.mock.method(console, "log", () => {});
  const noop = async () => 0;
  const executeRaw = [];
  const notified = [];
  const state = {
    dueDateRows,
    notify: async (taskId, projectId, userId) => {
      notified.push(taskId);
      return notify(taskId, projectId, userId);
    },
  };
  const db = {
    reminder: { findMany: async () => [] },
    chatSession: { findMany: async () => [] },
    $queryRaw: async (sql) => (sql.join("").includes("UPDATE") ? state.dueDateRows : []),
    $executeRaw: async (sql, ...values) => {
      executeRaw.push({ sql: sql.join("?"), values });
      return 1;
    },
  };
  const mocks = {
    "@/lib/flags": { HTPR_9896_SKIP_DELETED_REMINDERS_FLAG: SKIP_DELETED_FLAG, isFeatureEnabled: async (key) => key !== SKIP_DELETED_FLAG },
    "@/lib/flags/modeCache": { withFeatureFlagSnapshot: (run) => run() },
    "@/lib/redis": { getRedis: async () => redis },
    "@/lib/qstash": { withQstashSignature: (run) => run },
    "@/lib/prisma": { default: db },
    "@/utils/controllers/reminders/invokeReminder": { invokeDueReminder: noop },
    "@/utils/controllers/tasks/invokeDueDate": { createDueDateOverdueNotifications: (...args) => state.notify(...args) },
    "@/utils/controllers/tasks/invokeTaskDelete": { claimAndInvokeTaskDelete: noop, HARD_DELETE_PROCESSING_TIMEOUT_MINUTES: 10 },
    "@/utils/controllers/ai-chat/invokeChatSessionExpiry": { CHAT_SESSION_EXPIRY_DAYS: 30, recreateSessionIfEmpty: noop },
    "@/utils/controllers/tasks/sweepAutoArchive": { sweepAutoArchives: async () => { if (onAutoArchive) await onAutoArchive(); return 0; } },
    "@/utils/controllers/tasks/sweepStaleNudges": { sweepStaleNudges: noop },
    "@/utils/controllers/tasks/sweepValentinWaitingOn": { sweepValentinWaitingOn: noop },
    "@/lib/cycleService": { sweepCycleRollovers: noop },
    "@/lib/agentWebhooks/delivery": { sweepAgentWebhookDeliveries: noop },
    "@/lib/agentWebhooks/taskCreatedRecovery": { sweepPendingAgentTaskCreatedWebhooks: noop },
    "@/lib/mcp/webhooks/outboxDelivery": { sweepBoardWebhookDeliveries: noop },
    "@/lib/agentRuns/service": { sweepExpiredAgentChatTurns: noop },
    "@/lib/googleCalendar/sync": { sweepGoogleCalendarConnections: noop },
  };
  let summary;
  const handler = loadModule("src/pages/api/queues/sweep.ts", mocks).default;
  return {
    redis,
    executeRaw,
    notified,
    state,
    run: async () => {
      await handler({}, { status: () => ({ json: (body) => { summary = body; } }) });
      return summary;
    },
  };
}

test("an expired sweep never deletes the lock a newer sweep already owns", async (t) => {
  const redis = memoryRedis();
  const h = harness(t, {
    redis,
    onAutoArchive: () => {
      redis.values.set(LOCK, "sweep-two-token");
    },
  });
  await h.run();
  assert.equal(redis.releases.length, 1);
  assert.notEqual(redis.releases[0].token, "sweep-two-token");
  assert.equal(redis.values.get(LOCK), "sweep-two-token");
});

test("a sweep that still owns the lock releases it with a compare-and-delete", async (t) => {
  const redis = memoryRedis();
  const h = harness(t, { redis });
  await h.run();
  assert.equal(redis.sets.length, 1);
  assert.equal(redis.sets[0].key, LOCK);
  assert.match(redis.sets[0].value, /^[0-9a-f-]{36}$/);
  assert.equal(redis.releases.length, 1);
  assert.equal(redis.releases[0].token, redis.sets[0].value);
  assert.equal(redis.values.get(LOCK), undefined);
});

test("a failed overdue notification unstamps only its own row and is not counted", async (t) => {
  const first = new Date("2026-10-09T10:00:00.000Z");
  const second = new Date("2026-10-09T11:30:00.000Z");
  const h = harness(t, {
    dueDateRows: [
      { id: 11, userId: 7, projectId: 15, dueDateNotifiedAt: first },
      { id: 12, userId: 7, projectId: 15, dueDateNotifiedAt: second },
    ],
    notify: async (taskId) => {
      if (taskId === 12) throw new Error("overdue notification failed");
    },
  });
  const summary = await h.run();
  assert.deepEqual(h.notified, [11, 12]);
  assert.equal(summary.dueDates, 1);
  assert.equal(h.executeRaw.length, 1);
  assert.deepEqual(h.executeRaw[0].values, [12, second]);
  assert.match(h.executeRaw[0].sql, /SET "dueDateNotifiedAt" = NULL/);
  assert.ok(!h.executeRaw.some((row) => row.values.includes(11)));
});
