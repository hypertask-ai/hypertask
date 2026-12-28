const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function scheduler(relativePath) {
  const jobs = [];
  const loaded = loadModule(relativePath, {
    "@/lib/qstash": { scheduleJobById: async (job) => { jobs.push(job); return { messageId: "job" }; } },
    "@/lib/prisma": { __esModule: true, default: { task: { findFirst: async () => ({ userId: 6 }) } } },
    "@/app/api/ai/_lib/taskSummaryFreshness": {
      taskSummaryOnViewEnabled: async () => false,
      markTaskSummaryStale: async () => false,
      resolveTaskSummaryOwner: async () => 6,
    },
  });
  return { schedule: loaded.default, jobs };
}

test("agent ticket and comment summaries are not scheduled, and a person's change still is", async () => {
  const tasks = scheduler("src/utils/controllers/queues/generateSummary.ts");
  await tasks.schedule({ taskId: 10, agentId: "agent-1", ownerUserId: 6 });
  await tasks.schedule({ taskId: 11, agentId: "agent-1", ownerUserId: 42 });
  await tasks.schedule({ taskId: 12, ownerUserId: 6 });
  assert.deepEqual(tasks.jobs.map((job) => job.body), [{ taskId: 12 }]);

  const comments = scheduler("src/utils/controllers/comments/scheduleCommentSummary.ts");
  await comments.schedule({ commentId: 8, agentId: "agent-1", ownerUserId: 6 });
  await comments.schedule({ commentId: 9, agentId: null, ownerUserId: 6 });
  assert.deepEqual(comments.jobs.map((job) => job.body), [{ commentId: 9 }]);
});

test("agent-created tickets and agent edits skip smart labels; a person's edit still classifies", async () => {
  const calls = [];
  const tasks = new Map([
    [1, { id: 1, projectId: 3, userId: 6, agentId: "agent-1", title: "Agent", description: "", updatedAt: new Date(), description_: null, project: { teamId: "team" } }],
    [2, { id: 2, projectId: 3, userId: 6, agentId: null, title: "Person", description: "", updatedAt: new Date(), description_: null, project: { teamId: "team" } }],
  ]);
  const loaded = loadModule("src/lib/ai/labelClassifier.ts", {
    "@/lib/prisma": { default: {
      task: { findFirst: async ({ where }) => tasks.get(where.id) ?? null, findMany: async () => [...tasks.values()] },
      taskLabel: { findMany: async () => [] },
      label: { findMany: async () => [{ id: "bug", ai_prompt: "Broken" }], findUnique: async () => ({ id: "bug", projectId: 3, ai_prompt: "Broken" }) },
      user: { findUnique: async () => ({ id: 100, displayName: "HyperAI" }) },
    } },
    "@/lib/net/downloadWithoutBrotli": {},
    "@/app/api/ai/_lib/planAllowancePolicy": { teamPlanAllowanceEnabled: async () => false },
    "@/app/api/ai/_lib/byokKeys": { getTeamGatewayApiKey: async () => "vck_fixture", resolveAutomaticAiModel: () => ({}) },
    "@/app/api/ai/_lib/planGate": { batchBackgroundAiEnabled: async () => false },
    "@/app/api/ai/_lib/modelProvider": { configureAiModelUsage() {}, gatewayProviderOptionsForModel: () => ({}), gatewayFundingSourceForApiKey: () => "gateway" },
    "@/app/api/ai/_lib/sharedAllowance": { gatewayCatalogModelSlug: (value) => value },
    "@/app/api/ai/_lib/allowanceError": { findSharedAiAllowanceError: () => undefined },
    "@/app/api/ai/_lib/taskContent": { convertHtmlToText: (value) => value || "" },
    "@/lib/ai/batch/batchJobs": { batchEligibleFunding: () => false, batchEligibleModel: () => false, labelTaskContentHash: () => "hash" },
    "@/lib/ai/labelClassifierBatch": { submitSmartLabelBatch: async () => {} },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 100 } },
    "@/lib/ai/labelClassifierOutput": loadModule("src/lib/ai/labelClassifierOutput.ts"),
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskUpdatedWebhook: async () => [], publishAgentWebhookDeliveries: async () => {} },
    "@/utils/controllers/activities/createLabelActivity": { default: async () => {} },
    "@vercel/functions": { waitUntil: () => {} },
    ai: { generateText: async () => { calls.push("model"); return { text: "[]" }; } },
  });
  await loaded.classifyNewTaskAiLabels(1, 3);
  await loaded.classifyTaskAiLabels(1, 3, new Set(), { agentId: "agent-1" });
  await assert.rejects(
    loaded.classifyTaskAiLabels(2, 3, new Set(), { agentId: null }),
    /\$transaction is not a function/,
  );
  assert.deepEqual(calls, ["model"]);
});
