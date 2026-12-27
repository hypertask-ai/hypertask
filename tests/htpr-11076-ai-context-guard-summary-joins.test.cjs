const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const summaryStubs = (generateText) => ({
  ai: { generateText },
  "@/lib/net/downloadWithoutBrotli": {},
  "@/lib/ai/prompts/registry": {},
  "@/app/api/ai/_lib/allowanceRefusal": { warnIfAllowanceRefused: () => false },
  "@/app/api/ai/_lib/allowanceError": { findSharedAiAllowanceError: () => null },
  "@/app/api/ai/_lib/modelProvider": {},
  "@/app/api/ai/_lib/byokKeys": {},
  "@/app/api/ai/_lib/taskContent": {},
  "@/app/api/ai/_lib/systemModelLadder": {},
});

function loadChatTeamContext(prisma) {
  return loadModule("src/app/api/ai/_lib/chatTeamContext.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/agentScope": {
      withAgentScopeRequest: (_request, run) => run(),
      prepareAgentScope: async () => {},
    },
    "@/lib/planFromStripePriceId": { STORE_PLAN_RANK: {} },
    "@/app/api/ai/_lib/planGate": {},
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });
}

test("the provider guard joins the board's team and still blocks a disabled provider", async () => {
  const queries = [];
  const { assertTeamAllowsModelRoute, AiProviderNotAllowedError } = loadModule(
    "src/app/api/ai/_lib/teamProviderGuard.ts",
    {
      "@/lib/aiProviders": { resolveTeamProviderEnabled: (settings, provider) => settings[provider] },
      "@/lib/prisma": {
        default: {
          project: {
            findUnique: async (query) => {
              queries.push(query);
              return { team: { aiProviderSettings: { openai: true, deepseek: false } } };
            },
          },
        },
      },
    },
  );

  await assertTeamAllowsModelRoute({ projectId: 15 }, { provider: "gateway", modelId: "openai/gpt-6-luna" });
  await assert.rejects(
    assertTeamAllowsModelRoute({ projectId: 15 }, { provider: "gateway", modelId: "deepseek/deepseek-v4.1-flash" }),
    AiProviderNotAllowedError,
  );
  assert.deepEqual(queries, [
    {
      relationLoadStrategy: "join",
      where: { id: 15 },
      select: { team: { select: { aiProviderSettings: true } } },
    },
  ]);
});

test("a missing comment is looked up with a join and never reaches the AI", async () => {
  const queries = [];
  let generations = 0;
  const { generateAndStoreCommentSummary } = loadModule("src/app/api/ai/_lib/commentSummaries.ts", {
    ...summaryStubs(async () => { generations += 1; }),
    "@/lib/prisma": {
      default: {
        comment: {
          findUnique: async (query) => {
            queries.push(query);
            return null;
          },
        },
      },
    },
  });

  assert.equal(await generateAndStoreCommentSummary(44), null);
  assert.equal(generations, 0);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
  assert.deepEqual(queries[0].where, { id: 44 });
});

test("a task that disappears after the owner lookup is read with a join and never reaches the AI", async () => {
  const queries = [];
  let generations = 0;
  const { generateAndStoreTaskSummary } = loadModule("src/app/api/ai/_lib/taskSummaries.ts", {
    ...summaryStubs(async () => { generations += 1; }),
    "@/lib/qstash": {},
    "@/lib/redis": { getRedis: async () => ({ set: async () => "OK", eval: async () => 1 }) },
    "@/lib/tasks/redactWaitingActivities": {},
    "@/app/api/ai/_lib/taskSummaryFreshness": { readTaskSummaryStaleMarker: async () => null },
    "@/lib/prisma": {
      default: {
        task: {
          findUnique: async (query) => {
            queries.push(query);
            return queries.length === 1 ? { userId: 6 } : null;
          },
        },
      },
    },
  });

  assert.equal(await generateAndStoreTaskSummary(91), null);
  assert.equal(generations, 0);
  assert.deepEqual(queries[0], { where: { id: 91 }, select: { userId: true } });
  assert.equal(queries.length, 2);
  assert.equal(queries[1].relationLoadStrategy, "join");
  assert.deepEqual(queries[1].where, { id: 91 });
});

test("chat on a requested board joins the board's team", async () => {
  const queries = [];
  const { resolveChatTeamContext } = loadChatTeamContext({
    project: {
      findFirst: async (query) => {
        queries.push(query);
        return { id: 42, teamId: "board-team", team: { aiProviderSettings: { openai: true } } };
      },
    },
  });

  assert.deepEqual(await resolveChatTeamContext({ userId: 6, requestedProjectId: 42 }), {
    teamId: "board-team",
    projectId: 42,
    aiProviderSettings: { openai: true },
  });
  assert.deepEqual(queries.map((query) => query.relationLoadStrategy), ["join"]);
});

test("agent chat joins the team of the agent's first board", async () => {
  const queries = [];
  const { resolveChatTeamContext } = loadChatTeamContext({
    chatSession: { findFirst: async () => ({ projectId: null, agentId: "agent-1" }) },
    project: {
      findFirst: async (query) => {
        queries.push(query);
        return { teamId: "agent-team", team: { aiProviderSettings: null } };
      },
    },
  });

  assert.deepEqual(await resolveChatTeamContext({ userId: 6, sessionId: "session-1" }), {
    teamId: "agent-team",
    projectId: null,
    aiProviderSettings: null,
  });
  assert.deepEqual(queries.map((query) => query.relationLoadStrategy), ["join"]);
});
