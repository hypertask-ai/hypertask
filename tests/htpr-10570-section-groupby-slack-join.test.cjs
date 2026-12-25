const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

test("section list overlaps findMany and groupBy with no per-section count calls", async () => {
  let active = 0, maxActive = 0, countCalls = 0, groupByArgs;
  const enter = async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await Promise.resolve();
    active -= 1;
  };
  const { createSectionTool } = loadModule("src/lib/ai/tools/section.ts", {
    ai: { tool: (config) => config },
    zod: require("zod"),
    "@/lib/mcp/sections/services": { createSection: async () => ({}), updateSection: async () => ({}), deleteSection: async () => ({}) },
    "@/lib/prisma": {
      __esModule: true,
      default: {
        section: {
          findMany: async () => {
            await enter();
            return [
              { id: 1, section_title: "Todo", projectId: 15, visibility: true, deleted: false, ranking: 0 },
              { id: 2, section_title: "Done", projectId: 15, visibility: true, deleted: false, ranking: 1 },
            ];
          },
        },
        task: {
          groupBy: async (args) => {
            groupByArgs = args;
            await enter();
            return [{ section: "Todo", _count: { _all: 3 } }, { section: "Other", _count: { _all: 9 } }];
          },
          count: async () => {
            countCalls += 1;
            return 0;
          },
        },
      },
    },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/lib/ai/bulkConfirmation": { requireCrossMessageConfirmation: async () => true },
    "@/lib/ai/tools/execution": { withToolErrors: (execute) => execute },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value, assertAccessibleProject: async () => true },
  });
  const tool = createSectionTool({
    sendStatus: () => {}, user: { id: 1 }, actingAgentId: null, confirmationSessionId: null, bulkPreviewsIssued: new Set(),
  }).hypertask_section;
  const result = await tool.execute({ action: "list", project_id: 15, include_hidden: false });
  assert.equal(result.success, true);
  assert.deepEqual(result.sections.map((section) => [section.section_title, section.taskCount]), [["Todo", 3], ["Done", 0]]);
  assert.equal(maxActive, 2);
  assert.equal(countCalls, 0);
  assert.deepEqual(groupByArgs.by, ["section"]);
  assert.deepEqual(groupByArgs.where, { projectId: 15, status: "Normal" });
});

test("collectBatches fallback joins the Slack thread read", async () => {
  const includeCalls = [];
  const batch = {
    id: "batch-1", gatewayBatchId: "gw-1", kind: "slack-summary", teamId: "team-1", userId: 7,
    model: "anthropic/claude-haiku-5.5", createdAt: new Date(), status: "pending", claimedAt: null,
    completedAt: null, lastCheckedAt: null,
    items: {
      "thread-1": {
        threadId: "thread-1", projectId: 15, taskIds: [91], deliveredTaskIds: [], lastMessageTsAtSubmit: "10.0",
        participants: ["Ann"], permalink: "https://example.slack.com/archives/C1/p1",
      },
    },
  };
  const prisma = {
    aiBatch: { findMany: async () => [batch], update: async () => {}, updateMany: async () => ({ count: 1 }) },
    user: { findUnique: async () => ({ id: 100, email: "bot@example.com", displayName: "HyperAI", photoURL: null }) },
    task: { findMany: async () => [{ id: 91, projectId: 15, userId: 42 }] },
    slackWatchedThread: {
      findMany: async () => [],
      findUnique: async (args) => {
        if (args.include) {
          includeCalls.push(args);
          return null;
        }
        return { lastSummarizedTs: null, summaryBatchId: "batch-1" };
      },
      updateMany: async () => ({ count: 0 }),
      update: async () => ({}),
    },
  };
  const { collectBatches } = loadModule("src/lib/ai/batch/collectBatches.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/app/api/ai/_lib/aiUsage": { logAiUsage: async () => {} },
    "@/app/api/ai/_lib/byokKeys": { getTeamGatewayApiKey: async () => "vck_fixture" },
    "@/app/api/ai/_lib/sharedAllowance": { modelPricing: async () => null, modelCostUsd: () => 0 },
    "@/lib/ai/batch/gatewayBatch": {
      gatewayBatchState: async () => "completed",
      gatewayBatchOutcomes: async (_key, _id, itemIds) =>
        itemIds.map((id) => ({ id, status: "succeeded", text: "not json", usage: { inputTokens: 1, outputTokens: 1 } })),
    },
    "@/lib/ai/labelClassifier": { getAiActor: async () => ({ id: 1 }), classifyLabelItemInstantly: async () => {}, applyAiLabelVerdict: async () => "applied" },
    "@/lib/ai/spend/batchHold": { settleHeldBatch: async () => {} },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 100 } },
    "@/lib/crypto/byokCipher": { decryptSecret: () => "token" },
    "@/lib/slack/threadSummary": { buildSlackThreadSummaryComment: async () => "" },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async () => ({ id: 1 }) },
  });
  const result = await collectBatches();
  assert.equal(result.completed, 1);
  assert.equal(includeCalls.length, 1);
  assert.equal(includeCalls[0].relationLoadStrategy, "join");
});

test("Slack event ticket matching joins task reads", async () => {
  const taskFindManyCalls = [];
  const { POST } = loadModule("src/app/api/slack/events/route.ts", {
    "@vercel/functions": { waitUntil: () => {} },
    "@/lib/prisma": {
      __esModule: true,
      default: {
        slackInstall: { findUnique: async () => ({ id: "install-1", teamId: "team-1" }) },
        slackWatchedThread: { findUnique: async () => null, upsert: async () => ({ id: "thread-1" }), updateMany: async () => ({ count: 0 }) },
        task: {
          findMany: async (args) => {
            taskFindManyCalls.push(args);
            return [{ id: 10, project: { teamId: "team-1" } }];
          },
        },
      },
    },
    "@/lib/slack/signature": { verifySlackSignature: () => true },
    "@/lib/slack/rateLimit": { claimSlackActionCapacity: async () => true },
    "@/lib/slack/assistant": { saveSlackAssistantContext: async () => {} },
    "@/lib/slack/uninstall": { deleteSlackInstallForRevocation: async () => ({}) },
    "@/lib/slack/taskCreateIntent": { claimSlackEventOnce: async () => true, hasSlackCreateTaskIntent: () => false },
    "@/lib/slack/taskCreate": { createSlackTaskFromThread: async () => {} },
    "@/lib/slack/chat": { handleSlackChat: async () => {}, postSlackAssistantWelcome: async () => {} },
  });
  const response = await POST(new Request("https://app.hypertask.ai/api/slack/events", {
    method: "POST",
    body: JSON.stringify({
      type: "event_callback", event_id: "Ev1", team_id: "T1",
      event: { type: "message", channel_type: "channel", channel: "C1", user: "U1", ts: "1.0", text: "See HTPR-10" },
    }),
  }));
  assert.equal(response.status, 200);
  assert.equal(taskFindManyCalls.length, 1);
  assert.equal(taskFindManyCalls[0].relationLoadStrategy, "join");
  assert.deepEqual(taskFindManyCalls[0].where.OR[0], { ticketNumber: { in: ["HTPR-10"] } });
});
