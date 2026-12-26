const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise((resolve) => setImmediate(resolve));

const snapshotAt = new Date("2026-12-01T12:00:00Z");
const task = {
  id: 7, projectId: 15, title: "Fix invoice", description: "Customer asks", userId: 6, agentId: null,
  updatedAt: snapshotAt, description_: null, project: { teamId: "team-1" },
};
const contentHash = (value) => JSON.stringify([value.title, value.description]);

function classifierHarness({ assigned = [] } = {}) {
  const started = [];
  const queries = [];
  const transactions = [];
  const gates = { task: deferred(), labels: deferred() };
  const labels = new Set(assigned);
  const row = (labelId) => ({ taskId: task.id, labelId, label: { id: labelId, value: labelId } });
  const record = (name, args) => { queries.push({ name, strategy: args.relationLoadStrategy }); };
  const tx = {
    $queryRaw: async () => [{ id: task.id }],
    task: { findUnique: async (args) => { record("lockedTask", args); return task; } },
    taskLabel: {
      findMany: async (args) => {
        record("taskLabels", args);
        return [...labels].filter((id) => !args.where.labelId || args.where.labelId.in.includes(id)).map(row);
      },
      upsert: async (args) => { record("upsert", args); labels.add(args.create.labelId); return row(args.create.labelId); },
      deleteMany: async ({ where }) => { labels.delete(where.labelId); return { count: 1 }; },
    },
  };
  const prisma = {
    task: {
      findFirst: async (args) => { started.push("task"); record("task", args); return gates.task.promise; },
      findMany: async (args) => { record("backfillTasks", args); return []; },
    },
    label: {
      findMany: async () => { started.push("labels"); return gates.labels.promise; },
      findUnique: async () => ({ id: "billing", projectId: 15, ai_prompt: "Billing" }),
    },
    $transaction: async (work) => { transactions.push("transaction"); return work(tx); },
  };
  const classifier = loadModule("src/lib/ai/labelClassifier.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/net/downloadWithoutBrotli": {},
    "@/app/api/ai/_lib/aiFunding": {},
    "@/app/api/ai/_lib/planAllowancePolicy": {},
    "@/app/api/ai/_lib/byokKeys": {},
    "@/app/api/ai/_lib/planGate": {},
    "@/app/api/ai/_lib/modelProvider": {},
    "@/app/api/ai/_lib/sharedAllowance": {},
    "@/app/api/ai/_lib/allowanceError": {},
    "@/app/api/ai/_lib/taskContent": { convertHtmlToText: (value) => value },
    "@/lib/ai/batch/batchJobs": { labelTaskContentHash: contentHash },
    "@/lib/ai/labelClassifierBatch": {},
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 100 } },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskUpdatedWebhook: async () => [], publishAgentWebhookDeliveries: async () => {} },
    "@/utils/controllers/activities/createLabelActivity": { default: async () => {} },
    "@vercel/functions": { waitUntil: () => {} },
    ai: {},
  });
  const apply = (overrides = {}) => classifier.applyAiLabelVerdict({
    taskId: task.id, projectId: task.projectId,
    definitions: [{ labelId: "billing", prompt: "Billing" }, { labelId: "design", prompt: "Design" }],
    matchingLabelIds: ["billing"], actor: { id: 100, displayName: "HyperAI" }, snapshotAt,
    contentHash: contentHash(task), ...overrides,
  });
  return { classifier, apply, started, queries, transactions, gates, labels };
}

const activeLabels = [
  { id: "billing", ai_prompt: "Billing", value: "Billing" },
  { id: "design", ai_prompt: "Design", value: "Design" },
];

test("label verdict overlaps the task and label reads and joins every relation read", async () => {
  const h = classifierHarness({ assigned: ["design"] });
  const pending = h.apply();
  await settle();
  assert.deepEqual([...h.started].sort(), ["labels", "task"]);
  assert.equal(h.transactions.length, 0);
  h.gates.task.resolve(task);
  h.gates.labels.resolve(activeLabels);
  assert.equal(await pending, undefined);
  assert.deepEqual([...h.labels], ["billing"]);
  assert.deepEqual(h.queries.map(({ name }) => name), ["task", "lockedTask", "taskLabels", "taskLabels", "upsert", "taskLabels"]);
  assert.deepEqual(h.queries.filter(({ strategy }) => strategy !== "join"), []);
});

for (const [name, current, overrides, expected] of [
  ["changed content", { ...task, title: "Fix invoice!" }, {}, "stale"],
  ["a newer edit without a content hash", { ...task, updatedAt: new Date(snapshotAt.getTime() + 1) }, { contentHash: undefined }, undefined],
  ["a missing task", null, {}, undefined],
]) {
  test(`label verdict stops before writing for ${name}`, async () => {
    const h = classifierHarness();
    h.gates.task.resolve(current);
    h.gates.labels.resolve(activeLabels);
    assert.equal(await h.apply(overrides), expected);
    assert.equal(h.transactions.length, 0);
    assert.deepEqual([...h.labels], []);
  });
}

test("single-task and backfill classification join their task reads", async () => {
  const h = classifierHarness();
  h.gates.task.resolve(null);
  h.gates.labels.resolve(activeLabels);
  await h.classifier.classifyLabelItemInstantly(7, 15, [{ labelId: "billing", prompt: "Billing" }]);
  await h.classifier.classifyTaskAiLabels(7, 15);
  await h.classifier.backfillAiLabel("billing");
  assert.deepEqual(h.queries, [
    { name: "task", strategy: "join" },
    { name: "task", strategy: "join" },
    { name: "backfillTasks", strategy: "join" },
  ]);
});

function slackHarness() {
  const started = [];
  const queries = [];
  const comments = [];
  const updates = [];
  const gates = { threads: deferred(), bot: deferred() };
  const { GET } = loadModule("src/app/api/cron/slack-thread-summaries/route.ts", {
    "@/lib/cronAuthorization": { hasValidCronAuthorization: () => true },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 77 } },
    "@/lib/crypto/byokCipher": { decryptSecret: () => "token" },
    "@/lib/redis": { getRedis: async () => null },
    "@/app/api/ai/_lib/planGate": { batchBackgroundAiEnabled: async () => false },
    "@/lib/slack/threadSummary": { buildSlackThreadSummaryComment: async () => "Summary" },
    "@/lib/slack/threadSummaryBatch": { submitSlackSummaryBatches: async () => ({ queued: [], failed: [] }) },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async (input) => { comments.push(input); } },
    "@/lib/prisma": { default: {
      slackWatchedThread: {
        fields: { lastMessageTs: "lastMessageTs" },
        findMany: async (query) => { started.push("threads"); queries.push(query); return gates.threads.promise; },
        update: async (query) => { updates.push(query); },
      },
      user: { findUnique: async ({ where }) => { started.push(`user:${where.id}`); return gates.bot.promise; } },
      task: { findMany: async () => [{ id: 10, projectId: 15, userId: 42 }] },
    } },
  });
  return { started, queries, comments, updates, gates, run: () => GET(new Request("https://app.hypertask.ai/api/cron/slack-thread-summaries")) };
}

const thread = {
  id: "t1", lastMessageTs: "1.0", lastSummarizedTs: null, summaryBatchId: null, matchedTaskIds: [10], channelId: "C1", threadTs: "1.0",
  install: { teamId: "team-1", installedByUserId: 6, encryptedBotToken: "x", team: { aiProviderSettings: {} } },
};

test("slack summaries join installs and overlap the thread and bot reads", async () => {
  const h = slackHarness();
  const pending = h.run();
  await settle();
  assert.deepEqual([...h.started].sort(), ["threads", "user:77"]);
  assert.equal(h.queries[0].relationLoadStrategy, "join");
  h.gates.threads.resolve([thread]);
  h.gates.bot.resolve({ id: 77, displayName: "HyperAI" });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { candidates: 1, summarized: 1, batched: 0, failed: [] });
  assert.equal(h.comments[0].creatorId, 77);
  assert.equal(h.updates.length, 1);
});

test("slack summaries still fail without posting when the bot user is missing", async () => {
  const h = slackHarness();
  h.gates.threads.resolve([thread]);
  h.gates.bot.resolve(null);
  assert.equal((await h.run()).status, 500);
  assert.equal(h.comments.length, 0);
  assert.equal(h.updates.length, 0);
});
