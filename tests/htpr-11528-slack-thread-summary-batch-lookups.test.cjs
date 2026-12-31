const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTs } = require("./slack-app-fixtures.cjs");

const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise((resolve) => setImmediate(resolve));
const bot = { id: 77, displayName: "HyperAI" };

const watchedThread = (id, matchedTaskIds, install = {}) => ({
  id, matchedTaskIds, lastMessageTs: "1.0", lastSummarizedTs: null, summaryBatchId: null, channelId: "C1", threadTs: id,
  install: { teamId: "team-a", installedByUserId: 6, encryptedBotToken: "cipher", team: { aiProviderSettings: {} }, ...install },
});

const taskRow = (id, teamId, status = "Normal") => ({ id, teamId, status, projectId: 15, userId: 42 });

function harness({ threads, rows = [], leaseReply = "OK", failFirstTaskQuery = false, gates }) {
  const started = [], taskQueries = [], gateCalls = [], updates = [], posted = [];
  let failNext = failFirstTaskQuery;
  const redis = { set: async () => leaseReply, get: async () => null, eval: async () => 1 };
  const startup = async (name, value) => {
    started.push(name);
    if (gates) await gates[name].promise;
    return value;
  };
  const { GET } = loadTs("src/app/api/cron/slack-thread-summaries/route.ts", {
    "@/lib/cronAuthorization": { hasValidCronAuthorization: () => true },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: bot.id } },
    "@/lib/crypto/byokCipher": { decryptSecret: () => "token" },
    "@/lib/redis": { getRedis: () => startup("redis", redis) },
    "@/app/api/ai/_lib/planGate": { batchBackgroundAiEnabled: async (userId) => { gateCalls.push(userId); return false; } },
    "@/lib/slack/threadSummary": { buildSlackThreadSummaryComment: async ({ threadTs }) => threadTs },
    "@/lib/slack/threadSummaryBatch": {
      prepareSlackSummaryForBatch: async () => { throw new Error("batch is off"); },
      submitSlackSummaryBatches: async () => ({ queued: [], failed: [] }),
    },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async ({ text, taskId }) => { posted.push([text, taskId]); } },
    "@/lib/prisma": { __esModule: true, default: {
      slackWatchedThread: {
        fields: { lastMessageTs: "lastMessageTs" },
        findMany: () => startup("threads", threads),
        update: async (query) => { updates.push(query); },
      },
      user: { findUnique: () => startup("bot", bot) },
      task: { findMany: async (query) => {
        taskQueries.push(query);
        if (failNext) { failNext = false; throw new Error("database unavailable"); }
        return rows
          .filter((row) => query.where.id.in.includes(row.id) && row.teamId === query.where.project.teamId && row.status !== query.where.status.not)
          .map(({ id, projectId, userId }) => ({ id, projectId, userId }));
      } },
    } },
  });
  const run = async () => {
    const response = await GET(new Request("https://app.hypertask.ai/api/cron/slack-thread-summaries"));
    return { status: response.status, body: await response.json() };
  };
  return { run, started, taskQueries, gateCalls, updates, posted };
}

test("threads in one team share one task query and each posts only to its own tasks", async () => {
  const h = harness({
    threads: [watchedThread("t1", [10, 11, 10]), watchedThread("t2", [11, 12, 13, 20])],
    rows: [taskRow(12, "team-a"), taskRow(11, "team-a"), taskRow(10, "team-a"), taskRow(13, "team-a", "Deleted"), taskRow(20, "team-b")],
  });
  const { status, body } = await h.run();
  assert.equal(status, 200);
  assert.deepEqual(body, { candidates: 2, summarized: 2, batched: 0, failed: [] });
  assert.deepEqual(h.taskQueries, [{
    where: { id: { in: [10, 11, 12, 13, 20] }, status: { not: "Deleted" }, project: { teamId: "team-a" } },
    select: { id: true, projectId: true, userId: true },
  }]);
  assert.deepEqual(h.posted, [["t1", 10], ["t1", 11], ["t2", 11], ["t2", 12]]);
});

test("each team gets its own scoped query and each installer one batch check", async () => {
  const other = { teamId: "team-b", installedByUserId: 7 };
  const h = harness({
    threads: [watchedThread("a1", [10]), watchedThread("b1", [20], other), watchedThread("a2", [11]), watchedThread("b2", [21], other)],
    rows: [taskRow(10, "team-a"), taskRow(11, "team-a"), taskRow(20, "team-b"), taskRow(21, "team-b")],
  });
  assert.equal((await h.run()).body.summarized, 4);
  assert.deepEqual(h.taskQueries.map(({ where }) => [where.project.teamId, where.id.in]), [["team-a", [10, 11]], ["team-b", [20, 21]]]);
  assert.deepEqual(h.gateCalls, [6, 7]);
  assert.deepEqual(h.posted, [["a1", 10], ["b1", 20], ["a2", 11], ["b2", 21]]);
});

test("threads leased by another run trigger no task query", async () => {
  const h = harness({ threads: [watchedThread("t1", [10])], rows: [taskRow(10, "team-a")], leaseReply: null });
  assert.equal((await h.run()).body.summarized, 0);
  assert.equal(h.taskQueries.length, 0);
  assert.equal(h.updates.length, 0);
});

test("a failed task query fails only its own thread and the next thread retries", async () => {
  const h = harness({
    threads: [watchedThread("t1", [10]), watchedThread("t2", [11])],
    rows: [taskRow(10, "team-a"), taskRow(11, "team-a")],
    failFirstTaskQuery: true,
  });
  const { body } = await h.run();
  assert.deepEqual(body.failed, ["t1"]);
  assert.equal(body.summarized, 1);
  assert.deepEqual(h.posted, [["t2", 11]]);
});

test("Redis, thread and bot loads start together", async () => {
  const gates = { redis: deferred(), threads: deferred(), bot: deferred() };
  const h = harness({ threads: [], gates });
  const pending = h.run();
  await settle();
  assert.deepEqual([...h.started].sort(), ["bot", "redis", "threads"]);
  for (const gate of Object.values(gates)) gate.resolve();
  assert.equal((await pending).status, 200);
});

test("a thread without matched tasks is marked summarized with a narrow select and no task query", async () => {
  const h = harness({ threads: [watchedThread("t1", [])] });
  assert.equal((await h.run()).status, 200);
  assert.equal(h.taskQueries.length, 0);
  assert.equal(h.posted.length, 0);
  assert.deepEqual(h.updates, [{ where: { id: "t1" }, data: { lastSummarizedTs: "1.0" }, select: { id: true } }]);
});
