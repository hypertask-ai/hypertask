const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));

function gate() {
  const started = [];
  let release;
  const opened = new Promise((resolve) => { release = resolve; });
  return {
    started,
    release,
    hold: (name, result) => async () => {
      started.push(name);
      await opened;
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

const project = { id: 15, name: "board", title: "Board" };
const view = {
  id: "view-1",
  userId: 6,
  title: "Sprint",
  slug: null,
  visibility: "Public",
  createdAt: new Date("2026-12-28T10:00:00.000Z"),
  lastUsedAt: null,
  owner: { id: 6, email: "owner@example.test", displayName: "Owner" },
  ViewLastUsed: [],
};

function listViews(prisma, query) {
  const { GET } = loadModule("src/lib/mcp/operations/view/operation.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/mcp/agents/readRoleGuard": {},
    "@/lib/mcp/idempotency/idempotentResponse": {},
    "@/lib/mcp/operationCrashReport": {
      reportMcpOperationCrash: (_request, error) => { throw error; },
    },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: "agent-1", teamScope: { teamId: "team-1" } }),
    },
    "@/lib/mcp/tasks/services": {},
    "@/lib/mcp/views/services": {},
    "@/utils/controllers/projects/getAllIncludes": {
      savedViewBoardAccessWhere: (userId, agentId, teamScope) => ({ access: { userId, agentId, teamScope } }),
    },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {
      sanitizeBoardFilters: (value) => value,
      projectVisibleViewRelations: (value) => value,
    },
  });
  return GET(new NextRequest(`https://app.hypertask.ai/api/mcp/view${query}`));
}

for (const [name, board, status] of [
  ["an accessible board lists its views", { id: 15 }, 200],
  ["a missing board still returns 404", null, 404],
]) {
  test(`one-board listing starts all three reads together: ${name}`, async () => {
    const reads = gate();
    const pending = listViews({
      project: { findFirst: reads.hold("board", board) },
      view: {
        count: reads.hold("count", 1),
        findMany: reads.hold("views", [
          { ...view, project_view: { default_view_id: "view-1", user_project_views: [], project } },
        ]),
      },
    }, "?projectId=15");
    await settle();
    const startedBeforeRelease = [...reads.started].sort();
    reads.release();
    const response = await pending;
    const body = await response.json();

    assert.deepEqual(startedBeforeRelease, ["board", "count", "views"]);
    assert.equal(response.status, status);
    if (status === 404) {
      assert.deepEqual(body, { success: false, error: "Project not found" });
    } else {
      assert.equal(body.total, 1);
      assert.deepEqual(body.views.map(({ id }) => id), ["view-1"]);
    }
  });
}

for (const [name, containers, ids] of [
  ["with boards", [{ id: "pv-1", default_view_id: "view-1", default_view: view, user_project_views: [], project }], ["view-1"]],
  ["without boards", [], []],
]) {
  test(`all-board listing filters access in one read ${name}`, async () => {
    const queries = [];
    let projectReads = 0;
    const response = await listViews({
      project: { findMany: async () => { projectReads += 1; return [{ id: 15 }]; } },
      project_View: { findMany: async (query) => { queries.push(query); return containers; } },
    }, "?limit=5&offset=0");
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(projectReads, 0);
    assert.equal(queries.length, 1);
    assert.equal(queries[0].relationLoadStrategy, "join");
    assert.deepEqual(queries[0].where, {
      project: {
        status: "Normal",
        access: { userId: 6, agentId: "agent-1", teamScope: { teamId: "team-1" } },
      },
    });
    assert.deepEqual(body.views.map(({ id }) => id), ids);
    assert.deepEqual({ ...body, views: [] }, { success: true, views: [], total: ids.length, limit: 5, offset: 0 });
  });
}

function summaryFixture({ context = { haiku55Enabled: false }, key = "gateway-key", systemModel }) {
  const lookups = gate();
  const errors = [];
  const usedKeys = [];
  const { generateAndStoreCommentSummary } = loadModule("src/app/api/ai/_lib/commentSummaries.ts", {
    ai: { generateText: async () => ({ text: "Short summary", finishReason: "stop" }) },
    "@/lib/net/downloadWithoutBrotli": {},
    "@/lib/ai/prompts/registry": { renderPrompt: (_key, fallback) => fallback },
    "@/app/api/ai/_lib/allowanceRefusal": { warnIfAllowanceRefused: () => null },
    "@/app/api/ai/_lib/allowanceError": { findSharedAiAllowanceError: () => null },
    "@/app/api/ai/_lib/modelProvider": {
      resolveAiModel: (_provider, _model, credential) => { usedKeys.push(credential); return {}; },
      configureAiModelUsage: () => undefined,
      providerOptionsForAiModel: () => ({}),
    },
    "@/app/api/ai/_lib/byokKeys": {
      getAiDefaultModelContext: lookups.hold("context", context),
      getTeamGatewayApiKey: lookups.hold("key", key),
    },
    "@/app/api/ai/_lib/taskContent": { convertHtmlToText: (text) => text.trim() },
    "@/app/api/ai/_lib/systemModelLadder": { resolveSystemModel: () => systemModel },
    "@/lib/prisma": {
      default: {
        comment: {
          findUnique: async () => ({
            id: 44,
            text: "word ".repeat(150),
            summary: null,
            summaryTextHash: null,
            activity: null,
            creatorId: 6,
            agentId: null,
            task: { id: 91, userId: 6, projectId: 15, project: { teamId: "team-1", team: { aiProviderSettings: {} } } },
          }),
          updateMany: async () => ({ count: 1 }),
        },
      },
    },
  }, { globals: { console: { ...console, error: (...args) => errors.push(args) } } });
  return {
    errors,
    usedKeys,
    run: async () => {
      const pending = generateAndStoreCommentSummary(44);
      await settle();
      const startedBeforeRelease = [...lookups.started].sort();
      lookups.release();
      return { summary: await pending, startedBeforeRelease };
    },
  };
}

const gatewayModel = { model: "test-model", provider: "gateway" };

test("comment summaries start the model context and gateway key lookups together", async () => {
  const fixture = summaryFixture({ systemModel: gatewayModel });

  assert.deepEqual(await fixture.run(), { summary: "Short summary", startedBeforeRelease: ["context", "key"] });
  assert.deepEqual(fixture.usedKeys, ["gateway-key"]);
  assert.deepEqual(fixture.errors, []);
});

test("a key failure stays quiet when no summary model is allowed", async () => {
  const fixture = summaryFixture({ key: new Error("key lookup failed"), systemModel: null });

  assert.equal((await fixture.run()).summary, null);
  assert.deepEqual(fixture.usedKeys, []);
  assert.deepEqual(fixture.errors, []);
});

test("a context failure is reported ahead of a key failure", async () => {
  const contextError = new Error("context lookup failed");
  const fixture = summaryFixture({ context: contextError, key: new Error("key lookup failed"), systemModel: gatewayModel });

  assert.equal((await fixture.run()).summary, null);
  assert.deepEqual(fixture.errors, [["[commentSummaries] failed to generate summary:", contextError]]);
});

test("a key failure is reported when a summary model is allowed", async () => {
  const keyError = new Error("key lookup failed");
  const fixture = summaryFixture({ key: keyError, systemModel: gatewayModel });

  assert.equal((await fixture.run()).summary, null);
  assert.deepEqual(fixture.usedKeys, []);
  assert.deepEqual(fixture.errors, [["[commentSummaries] failed to generate summary:", keyError]]);
});
