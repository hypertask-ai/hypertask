const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
function load(file, mocks) {
  const javascript = ts.transpileModule(read(file), { compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const module_ = { exports: {} };
  const importModule = (name) => {
    if (Object.hasOwn(mocks, name)) return { __esModule: true, ...mocks[name] };
    if (!name.startsWith("@/") && !name.startsWith(".")) return require(name);
    assert.fail(`Unmocked import ${name}`);
  };
  new Function("require", "module", "exports", javascript)(importModule, module_, module_.exports);
  return module_.exports;
}
function matches(reminder, where) {
  for (const [key, condition] of Object.entries(where)) {
    if (key === "status" && reminder.status !== condition) return false;
    else if (key === "remindAt" && !(reminder.remindAt <= condition.lte)) return false;
    else if (key === "task" && reminder.task.status === condition.status.not) return false;
    else if (!["status", "remindAt", "task"].includes(key)) assert.fail(`Unexpected reminder filter ${key}`);
  }
  return true;
}
async function sweepOnce(reminders, { skipDeleted = true } = {}) {
  const invoked = [], writes = [], queries = [];
  const reminderModel = {
    findMany: async ({ where }) => { queries.push(where); return reminders.filter((reminder) => matches(reminder, where)); },
    update: async () => writes.push("update"),
    updateMany: async () => writes.push("updateMany"),
    delete: async () => writes.push("delete"),
    deleteMany: async () => writes.push("deleteMany"),
  };
  const noop = async () => 0;
  const mocks = {
    "@/lib/flags": {
      HTPR_7042_NEON_WORK_AVOIDANCE_FLAG: "htpr-7042-neon-work-avoidance",
      HTPR_9896_SKIP_DELETED_REMINDERS_FLAG: "htpr-9896-skip-deleted-reminders",
      isFeatureEnabled: async (key) => key === "htpr-9896-skip-deleted-reminders" && skipDeleted,
    },
    "@/lib/flags/modeCache": { withFeatureFlagSnapshot: (run) => run() },
    "@/lib/redis": { getRedis: async () => ({ set: async () => "OK", del: async () => 1 }) },
    "@/lib/qstash": { withQstashSignature: (run) => run },
    "@/lib/prisma": { default: { reminder: reminderModel, chatSession: { findMany: async () => [] }, $queryRaw: async () => [] } },
    "@/utils/controllers/reminders/invokeReminder": { invokeDueReminder: async (reminder) => { invoked.push(reminder.id); return "invoked"; } },
    "@/utils/controllers/tasks/invokeDueDate": { createDueDateOverdueNotifications: noop },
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
  };
  let summary;
  const handler = load("src/pages/api/queues/sweep.ts", mocks).default;
  await handler({}, { status: () => ({ json: (body) => { summary = body; } }) });
  return { invoked, writes, summary, queries };
}
const due = new Date(Date.now() - 60_000);
const reminder = (id, taskStatus, overrides = {}) => ({ id, status: "Normal", remindAt: due, taskId: id, task: { status: taskStatus }, ...overrides });
test("flag on: sweep skips due reminders on Deleted tasks and still invokes reminders on live tasks", async () => {
  const { invoked, writes, summary } = await sweepOnce([
    reminder(1, "Normal"),
    reminder(2, "Deleted"),
    reminder(3, "Archive"),
    reminder(4, "Deleted"),
    reminder(5, "Normal", { remindAt: new Date(Date.now() + 3_600_000) }),
  ]);
  assert.deepEqual(invoked, [1, 3]);
  assert.equal(summary.reminders, 2);
  assert.deepEqual(writes, []);
});
test("flag on: Deleted-task reminders stay intact and fire again once the task is restored", async () => {
  const rows = [reminder(7, "Deleted")];
  assert.deepEqual((await sweepOnce(rows)).invoked, []);
  assert.deepEqual(rows[0], reminder(7, "Deleted"));
  rows[0].task.status = "Normal";
  assert.deepEqual((await sweepOnce(rows)).invoked, [7]);
});
test("flag off: sweep keeps the previous reminder query and still invokes Deleted-task reminders", async () => {
  const { invoked, summary, queries, writes } = await sweepOnce([
    reminder(1, "Normal"),
    reminder(2, "Deleted"),
    reminder(3, "Archive"),
    reminder(5, "Normal", { remindAt: new Date(Date.now() + 3_600_000) }),
  ], { skipDeleted: false });
  assert.deepEqual(invoked, [1, 2, 3]);
  assert.equal(summary.reminders, 3);
  assert.deepEqual(writes, []);
  assert.equal(queries.length, 1);
  assert.deepEqual(Object.keys(queries[0]).sort(), ["remindAt", "status"]);
});
test("flag on: reminder query filters out Deleted tasks", async () => {
  const { queries } = await sweepOnce([reminder(1, "Normal")]);
  assert.deepEqual(queries[0].task, { status: { not: "Deleted" } });
});
