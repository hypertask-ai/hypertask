const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const noop = async () => {};

test("generateCommentsHandler joins task and both comment branches", async () => {
  const calls = { taskFindUnique: [], commentFindMany: [] };
  const prisma = {
    task: {
      findUnique: async (args) => {
        calls.taskFindUnique.push(args);
        return { id: 20, projectId: 15, uniqueIndex: 1 };
      },
    },
    comment: {
      findMany: async (args) => {
        calls.commentFindMany.push(args);
        return [];
      },
    },
  };
  const { generateCommentsHandler } = loadModule("src/pages/api/ai/generateComments.ts", {
    "@/lib/auth/agentScope": { withAgentScopeRequest: (req, fn) => fn() },
    "@/lib/errors/reportError": { reportError: noop },
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/utils/helperFunctions/multiPages": { extractTipTapContent: () => ({ mentions: [], src: [] }) },
    "@/utils/controllers/ai/task/generateCommentsController": { getReactionMetadata: () => ({}) },
    "@/utils/controllers/ai/task/buildTaskPayloadForAI": { buildTaskPayloadForAI: () => ({}) },
    "@/app/api/ai/_lib/aiErrorReport": { reportAiRequestError: noop },
  });

  await generateCommentsHandler(20, [], 7);
  assert.equal(calls.taskFindUnique.length, 1);
  assert.equal(calls.taskFindUnique[0].relationLoadStrategy, "join");
  assert.equal(calls.commentFindMany.length, 1);
  assert.equal(calls.commentFindMany[0].relationLoadStrategy, "join");

  await generateCommentsHandler(20, [11, 12], 7);
  assert.equal(calls.taskFindUnique.length, 2);
  assert.equal(calls.taskFindUnique[1].relationLoadStrategy, "join");
  assert.equal(calls.commentFindMany.length, 2);
  assert.equal(calls.commentFindMany[1].relationLoadStrategy, "join");
});

test("turbopuffer upserts join all indexed relation reads", async () => {
  const calls = { taskFindFirst: [], commentFindFirst: [], commentFindMany: [], pageFindFirst: [] };
  const prisma = {
    task: { findFirst: async (args) => { calls.taskFindFirst.push(args); return null; } },
    comment: {
      findFirst: async (args) => { calls.commentFindFirst.push(args); return null; },
      findMany: async (args) => { calls.commentFindMany.push(args); return []; },
    },
    page: { findFirst: async (args) => { calls.pageFindFirst.push(args); return null; } },
  };
  const helper = loadModule("src/utils/controllers/turbopuffer/turbopufferHelper.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": stubFlags({}),
    "@/app/api/ai/_lib/aiUsage": { logAiUsage: noop },
    "@/app/api/ai/_lib/aiFundingHelpers": { isVercelAiGatewayKey: () => false },
    "@/app/api/ai/_lib/boardMemoryContract": { buildCustomInstructionSearchFilters: () => [] },
    "@/utils/controllers/search/rankHits": {
      buildSearchStatusFilter: () => null,
      parseTicketSearchQuery: () => null,
      TRASHED_STATUSES: [],
    },
    "@/lib/ai/spend/embeddingRoute": {
      embeddingSpendMode: async () => ({ mode: "keyword" }),
      withSpendCharge: async (_route, _teamId, _texts, run) => run(),
    },
    "@/lib/turbopuffer": {
      default: { namespace: () => ({ write: noop, query: async () => ({ rows: [] }) }) },
      turbopufferNamespaces: { task: { name: "tasks" }, comment: { name: "comments" }, page: { name: "pages-v2" } },
    },
  });

  await helper.upsertTaskToTurbopuffer(1);
  await helper.upsertCommentToTurbopuffer(2);
  await helper.upsertPageToTurbopuffer(3);
  await helper.upsertAllCommentsToTurbopuffer(4);

  for (const args of [
    calls.taskFindFirst[0],
    calls.commentFindFirst[0],
    calls.pageFindFirst[0],
    calls.commentFindMany[0],
  ]) {
    assert.equal(args.relationLoadStrategy, "join");
  }
});
