const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness({ createdAt = new Date(), updateError, stateError } = {}) {
  const events = [];
  const calls = { updates: [], claims: [], fallbackReads: [], threadUpdates: [], comments: [] };
  const batch = {
    id: "batch-1", gatewayBatchId: "gw-1", kind: "slack-summary", teamId: "team-1", userId: 7,
    model: "anthropic/claude-haiku-5.5", createdAt,
    items: {
      a: {
        threadId: "a", projectId: 15, taskIds: [91], lastMessageTsAtSubmit: "10.0",
        participants: ["Ann"], permalink: "https://example.slack.com/archives/C1/p1",
      },
    },
  };
  const install = { team: { aiProviderSettings: null }, encryptedBotToken: "x", installedByUserId: 7, teamId: "team-1" };
  const prisma = {
    aiBatch: {
      findMany: async () => [batch],
      update: async (args) => {
        calls.updates.push(args);
        if (!args.data.lastCheckedAt) return { id: batch.id };
        events.push("checked:start");
        await settle();
        events.push("checked:end");
        if (updateError) throw updateError;
        return { id: batch.id };
      },
      updateMany: async (args) => { calls.claims.push(args.data.status); return { count: 1 }; },
    },
    user: { findUnique: async () => ({ id: 100, email: "bot@example.com", displayName: "HyperAI", photoURL: null }) },
    task: { findMany: async () => { events.push("tasks"); return [{ id: 91, projectId: 15, userId: 41 }]; } },
    slackWatchedThread: {
      findMany: async ({ where }) => where.id ? [{ id: "a", lastSummarizedTs: null, summaryBatchId: batch.id }] : [],
      findUnique: async (args) => { calls.fallbackReads.push(args); return { channelId: "C1", threadTs: "1.0", install }; },
      update: async (args) => { calls.threadUpdates.push(args); return { id: "a" }; },
    },
  };
  const { collectBatches } = loadModule("src/lib/ai/batch/collectBatches.ts", {
    "@/lib/prisma": { default: prisma },
    "@/app/api/ai/_lib/aiUsage": { logAiUsage: async () => { events.push("usage"); } },
    "@/app/api/ai/_lib/byokKeys": { getTeamGatewayApiKey: async () => { events.push("plan"); return "vck_fixture"; } },
    "@/app/api/ai/_lib/sharedAllowance": { modelPricing: async () => null, modelCostUsd: () => 0 },
    "@/lib/ai/batch/gatewayBatch": {
      gatewayBatchState: async () => { if (stateError) throw stateError; return "completed"; },
      gatewayBatchOutcomes: async (_key, _id, ids) =>
        ids.map((id) => ({ id, status: "succeeded", text: "not json", usage: { inputTokens: 1, outputTokens: 1 } })),
    },
    "@/lib/ai/labelClassifier": {},
    "@/lib/ai/spend/batchHold": { settleHeldBatch: async () => {} },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 100 } },
    "@/lib/crypto/byokCipher": { decryptSecret: () => "token" },
    "@/lib/slack/threadSummary": { buildSlackThreadSummaryComment: async () => "<p>instant</p>" },
    "@/utils/controllers/comments/createCommentService": {
      createCommentService: async ({ taskId, text }) => { calls.comments.push([taskId, text]); },
    },
  });
  return { collectBatches, events, calls };
}

test("planning overlaps the check stamp and the Slack fallback stays joined and narrow", async () => {
  const h = harness();
  assert.equal((await h.collectBatches()).completed, 1);
  assert.deepEqual(h.events, ["checked:start", "plan", "checked:end", "tasks", "usage"]);
  assert.equal(h.calls.fallbackReads.length, 1);
  assert.equal(h.calls.fallbackReads[0].relationLoadStrategy, "join");
  assert.deepEqual(h.calls.comments, [[91, "<p>instant</p>"]]);
  assert.equal(h.calls.updates.length, 2);
  for (const { select } of [...h.calls.updates, ...h.calls.threadUpdates]) assert.deepEqual(select, { id: true });
  assert.equal(h.calls.threadUpdates.length, 1);
});

test("a failed check stamp stops the batch before it is claimed", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const updateError = new Error("stamp failed");
  const h = harness({ updateError });
  assert.equal((await h.collectBatches()).completed, 0);
  assert.deepEqual(h.calls.claims, []);
  assert.equal(logged.mock.calls[0].arguments[1], updateError);
});

for (const [age, cancelled, claims] of [[26, 1, ["applying", "cancelled"]], [1, 0, []]]) {
  test(`a gateway error on a ${age} hour old batch cancels ${cancelled}`, async (t) => {
    t.mock.method(console, "error", () => {});
    const h = harness({ createdAt: new Date(Date.now() - age * 3600e3), stateError: new Error("gateway down") });
    assert.equal((await h.collectBatches()).cancelled, cancelled);
    assert.deepEqual(h.calls.claims, claims);
  });
}
