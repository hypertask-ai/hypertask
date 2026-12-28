const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const unexpected = (name) => async () => { throw new Error(`unexpected ${name}`); };
const SUMMARY_JSON = JSON.stringify({ outcome: "Ship on Friday", bullets: ["Docs first", "QA signs off"] });
const slackItem = (threadId, taskIds) => ({
  threadId, projectId: 15, taskIds, lastMessageTsAtSubmit: "10.0",
  participants: ["Ann"], permalink: "https://example.slack.com/archives/C1/p1",
});

test("Slack batch reads the bot, threads and tasks once, together, for every outcome", async () => {
  const started = [];
  const queries = {};
  const comments = [];
  const summarized = [];
  let release;
  const allStarted = new Promise((resolve) => { release = resolve; });
  const prefetch = async (name, args, rows) => {
    started.push(name);
    queries[name] = args;
    if (started.length === 3) release();
    await allStarted;
    return rows;
  };
  const batch = {
    id: "batch-1", gatewayBatchId: "gw-1", kind: "slack-summary", teamId: "team-1", userId: 7,
    model: "anthropic/claude-haiku-5.5", createdAt: new Date(),
    items: { a: slackItem("a", [91, 91, 92]), b: slackItem("b", [92, 93]), c: slackItem("c", [91]) },
  };
  const prisma = {
    aiBatch: { findMany: async () => [batch], update: async () => {}, updateMany: async () => ({ count: 1 }) },
    user: { findUnique: (args) => prefetch("user", args, { id: 100, email: "bot@example.com", displayName: "HyperAI", photoURL: null }) },
    task: {
      findMany: (args) => prefetch("tasks", args, [
        { id: 91, projectId: 15, userId: 41 },
        { id: 92, projectId: 15, userId: 42 },
      ]),
    },
    slackWatchedThread: {
      findMany: async (args) => args.where.id ? prefetch("threads", args, [
        { id: "a", lastSummarizedTs: null, summaryBatchId: "batch-1" },
        { id: "b", lastSummarizedTs: "20.0", summaryBatchId: "batch-1" },
        { id: "c", lastSummarizedTs: null, summaryBatchId: "other-batch" },
      ]) : [],
      findUnique: unexpected("slackWatchedThread.findUnique"),
      update: async ({ where, data }) => { summarized.push([where.id, data.lastSummarizedTs, data.summaryBatchId]); },
      updateMany: unexpected("slackWatchedThread.updateMany"),
    },
  };
  const { collectBatches } = loadModule("src/lib/ai/batch/collectBatches.ts", {
    "@/lib/prisma": { default: prisma },
    "@/app/api/ai/_lib/aiUsage": { logAiUsage: async () => {} },
    "@/app/api/ai/_lib/byokKeys": { getTeamGatewayApiKey: async () => "vck_fixture" },
    "@/app/api/ai/_lib/sharedAllowance": { modelPricing: async () => null, modelCostUsd: () => 0 },
    "@/lib/ai/batch/gatewayBatch": {
      gatewayBatchState: async () => "completed",
      gatewayBatchOutcomes: async (_key, _id, ids) =>
        ids.map((id) => ({ id, status: "succeeded", text: SUMMARY_JSON, usage: { inputTokens: 1, outputTokens: 1 } })),
    },
    "@/lib/ai/labelClassifier": {},
    "@/lib/ai/spend/batchHold": { settleHeldBatch: async () => {} },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 100 } },
    "@/lib/crypto/byokCipher": {},
    "@/lib/slack/threadSummary": {},
    "@/utils/controllers/comments/createCommentService": {
      createCommentService: async ({ taskId, ownerId }) => { comments.push([taskId, ownerId]); },
    },
  });

  assert.equal((await collectBatches()).completed, 1);
  assert.deepEqual([...started].sort(), ["tasks", "threads", "user"]);
  assert.deepEqual(queries.threads.where, { id: { in: ["a", "b", "c"] } });
  assert.deepEqual(queries.tasks.where, {
    id: { in: [91, 92, 93] }, status: { not: "Deleted" }, project: { teamId: "team-1" },
  });
  assert.deepEqual(comments, [[91, 41], [92, 42], [92, 42]]);
  assert.deepEqual(summarized, [["a", "10.0", null], ["b", "20.0", null]]);
});

function cycleHarness() {
  const reads = { project: 0, window: 0 };
  const saved = [];
  const row = (id, start, end) => ({
    id, number: id, projectId: 15, startDate: new Date(start), endDate: new Date(end), rolledOverAt: null,
  });
  const current = row(2, "2026-08-31", "2026-09-14");
  const next = row(3, "2026-09-14", "2026-09-28");
  const tx = {
    $executeRaw: async () => 0,
    project: {
      findUnique: async () => { reads.project += 1; return { id: 15 }; },
      update: async ({ data }) => { saved.push(data.cyclesEnabled); },
    },
    cycle: {
      findFirst: async () => current,
      findUnique: async () => next,
      findMany: async () => { reads.window += 1; return [current, next]; },
      updateMany: async () => ({ count: 0 }),
    },
  };
  const { setProjectCyclesEnabled } = loadModule("src/lib/cycleService.ts", {
    "@/lib/prisma": { default: {
      $transaction: (run) => run(tx),
      project: { findUnique: unexpected("post-transaction project.findUnique") },
      cycle: { findMany: unexpected("post-transaction cycle.findMany") },
    } },
    "@/lib/redis": { getRedis: async () => null },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
  });
  return { reads, saved, setProjectCyclesEnabled };
}

for (const [enabled, windowReads] of [[true, 0], [false, 1]]) {
  test(`setting cycles to ${enabled} returns the window without re-reading the board`, async () => {
    const h = cycleHarness();
    const overview = await h.setProjectCyclesEnabled(15, enabled, new Date("2026-09-02T18:30:00Z"));
    assert.deepEqual(overview, {
      enabled,
      current: { id: 2, number: 2, projectId: 15, startDate: "2026-08-31", endDate: "2026-09-14", rolledOverAt: null },
      next: { id: 3, number: 3, projectId: 15, startDate: "2026-09-14", endDate: "2026-09-28", rolledOverAt: null },
    });
    assert.deepEqual(h.saved, [enabled]);
    assert.deepEqual(h.reads, { project: 1, window: windowReads });
  });
}
