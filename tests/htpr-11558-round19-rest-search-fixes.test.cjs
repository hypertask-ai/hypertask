const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest, NextResponse } = require("next/server");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { load } = require("./task-route-loader.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const spec = require("../src/generated/openapi.json");

const OPS = "src/lib/mcp/operations";
const ORIGIN = "https://app.hypertask.ai";
const reply = async (response) => ({ status: response.status, body: await response.json() });

function writeRoute(path) {
  const touched = [];
  const miss = (name, value) => async () => (touched.push(name), value);
  const { POST } = load(`${OPS}/${path}/operation.ts`, {
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (run) => run,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
      withMcpRouteMutationLease: async (_db, _actor, run) => run(),
    },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/mcp/tasks/resolveTask": { findTaskByIdentifier: miss("resolve", null), taskIdentifierErrorResponse: () => null },
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: (_options, run) => run(() => {}) },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null, mcpVisibleAgentSelect: () => ({}) },
    ...Object.fromEntries(["internalTaskWrite", "mappers", "services"].map((name) => [`@/lib/mcp/tasks/${name}`, {}])),
    ...Object.fromEntries(["tasks/moveToDifferentBoard", "assignees/assign", "getMemberAndOwnerForBoard", "agents/boardMembers"].map((name) => [`@/utils/controllers/${name}`, {}])),
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/agents/visibility": {},
    "@/lib/realtime/server": {},
    "@/lib/prisma": { default: {
      task: { findFirst: miss("task", null), findMany: miss("task", []) },
      user: { findUnique: miss("user", null) },
    } },
  });
  const post = async (body) => reply(await POST(new NextRequest(`${ORIGIN}/api/mcp/${path}`, { method: "POST", body: JSON.stringify(body) })));
  return { post, touched };
}

for (const [path, valid, undocumented] of [
  ["tasks/delete", { task_id: 42 }, ["id"]],
  ["tasks/archive", { id: 42 }, ["id"]],
  ["tasks/move", { task_id: 42, target_project_id: 15 }, []],
  ["assignees/assign", { task_id: 42, user_ids: [6], mode: "multiple", intent: "assign" }, ["user_ids", "mode"]],
]) {
  test(`${path} refuses unknown fields before any lookup and keeps every real field`, async () => {
    const { post, touched } = writeRoute(path);
    for (const field of ["dry_run", "bogus"]) {
      const { status, body } = await post({ ...valid, [field]: true });
      assert.deepEqual([status, body.code, body.field], [400, "invalid_field", field]);
      assert.ok(body.error.startsWith(`Unknown field "${field}".`), body.error);
      const accepted = body.error.split("Accepted fields: ")[1].replace(/\.$/, "").split(", ");
      const { properties } = spec.paths[`/api/mcp/${path}`].post.requestBody.content["application/json"].schema;
      assert.deepEqual(accepted.sort(), [...Object.keys(properties), ...undocumented].sort());
    }
    assert.deepEqual(touched, []);
    const { body } = await post(valid);
    assert.doesNotMatch(body.error, /Unknown field/);
    assert.ok(touched.length > 0);
  });
}

const IMPOSSIBLE = ["2026-02-31", "2026-04-31", "2025-02-29", "2026-02-31T10:00:00Z"];
const REAL = ["2024-02-29", "2026-12-31", "2026-03-10T00:00:00Z", "2026-03-10T00:00:00+02:00"];

test("create and update refuse impossible due dates on real and dry runs", () => {
  const { validateCreateTaskBody } = load("src/lib/mcp/tasks/validators.ts");
  const { validateTaskUpdateIdentifiers } = load("src/lib/mcp/tasks/fields/validateIdentifiers.ts");
  const create = (due_date, dryRun) => {
    const result = validateCreateTaskBody({ project_id: 15, title: "x", due_date }, null, dryRun);
    return result.valid ? null : result.response.status;
  };
  const update = (due_date, dryRun) => {
    const result = validateTaskUpdateIdentifiers({ task_id: 1, due_date }, dryRun, { hasDueDate: true });
    return result instanceof NextResponse ? result.status : null;
  };
  for (const check of [create, update]) {
    for (const dryRun of [false, true]) {
      for (const date of IMPOSSIBLE) assert.equal(check(date, dryRun), 400, date);
      for (const date of [...REAL, null]) assert.equal(check(date, dryRun), null, String(date));
    }
  }
});

test("the task list refuses impossible due date filters", async () => {
  const { GET } = fixture().load(`${OPS}/tasks/operation.ts`);
  const status = async (name, date) => (await GET(new NextRequest(`${ORIGIN}/api/mcp/tasks?project_id=15&${name}=${encodeURIComponent(date)}`))).status;
  for (const name of ["due_date_before", "due_date_after"]) {
    for (const date of IMPOSSIBLE) assert.equal(await status(name, date), 400, `${name}=${date}`);
    for (const date of REAL) assert.equal(await status(name, date), 200, `${name}=${date}`);
  }
});

const row = (id, projectId, seen) => ({ id, type: "Comment", status: "Normal", projectId, taskId: id, userId: 6, seen, agentId: null, createdAt: "2026-12-01T00:00:00Z", project: { id: projectId, title: `Board ${projectId}` } });

function inbox(rows, { agentId = null, splits = [] } = {}) {
  const f = fixture();
  f.state.ctx.agentId = agentId && f.agent.id;
  const { getInboxTabs } = loadModule("src/utils/helperFunctions/inboxHelpers.ts");
  const structuredData = getInboxTabs(rows, splits);
  const { GET } = f.load(`${OPS}/inbox/list/operation.ts`, {
    "@/lib/mcp/agents": {},
    "@/utils/controllers/notifications/getAll": { default: async () => ({ status: 200, json: { structuredData, notifications: rows, splitsNoImportant: splits } }) },
    "@/utils/controllers/notifications/getStructuredInboxForAgent": { getStructuredInboxForAgent: async () => ({ ok: true, structuredData, notifications: rows }) },
  });
  return async (path = "/mcp/inbox/list") => (await GET(new NextRequest(`${ORIGIN}/api${path}`))).json();
}

test("inbox tabs say hasUnseen only when a row is unread, over REST and MCP", async () => {
  const { InboxService } = load("src/lib/mcp-server/lib/services/inbox.service.ts");
  for (const agentId of [null, "agent"]) {
    for (const [rows, expected] of [
      [[], { All: false }],
      [[row(1, 15, true), row(2, 4060, false)], { All: true, "Board 15": false, "Board 4060": true }],
      [[row(1, 15, true)], { All: false, "Board 15": false }],
    ]) {
      const get = inbox(rows, { agentId });
      for (const body of [await get(), await new InboxService({ makeRequest: get }).listInbox({})]) {
        for (const { tabs } of agentId ? [body.user_structured_data, body.agent_structured_data] : [body.structuredData]) {
          const unseen = Object.fromEntries(tabs.map((tab) => [tab.project, tab.hasUnseen]));
          for (const [name, value] of Object.entries(expected)) assert.equal(unseen[name], value, name);
        }
      }
    }
  }
});

test("an agent only sees inbox splits for its own boards", async () => {
  const splits = ["project:15", "project:2128", "project:999999", "project:99999999999", "system:@Mentions"];
  const body = await inbox([row(1, 15, false)], { agentId: "agent", splits })();
  assert.deepEqual(body.user_splits_no_important, ["project:15", "system:@Mentions"]);
  assert.deepEqual(body.user_structured_data.tabs.map(({ projectId }) => projectId).filter(Boolean), [15]);
  assert.deepEqual((await inbox([], { splits })()).splitsNoImportant, splits);
});

test("the time report answers a missing and a forbidden board alike and keeps archived boards", async () => {
  const f = fixture();
  f.projects.find(({ id }) => id === 4060).status = "Archive";
  const { GET } = f.load(`${OPS}/time/report/operation.ts`, { "@/lib/timeTracking": { listReport: async () => [] } });
  const report = async (board) => reply(await GET(new NextRequest(`${ORIGIN}/api/mcp/time/report?board=${board}`)));
  const missing = await report(999999);
  assert.deepEqual([missing.status, missing.body.error], [403, "Project not found or access denied"]);
  assert.deepEqual(await report(2128), missing);
  f.projects.find(({ id }) => id === 2128).status = "Archive";
  assert.deepEqual(await report(2128), missing);
  for (const board of [15, 4060]) assert.equal((await report(board)).status, 200, String(board));
});

test("API replies are private by default and keep a stricter header", async () => {
  const { wrapMcpRoute } = loadModule("src/lib/mcp/routeWrapper.ts", {
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
    "@/lib/api/refusal": { refusalOf: () => null },
    "@/lib/aiFeedback/automatic": { queueRestFailure: () => {} },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/tasks/agentMutationLeaseAdoption": {},
    "./operationCrashReport": { reportMcpOperationCrash: () => {}, reportUnexplainedMcpServerError: () => {} },
  });
  const header = async (headers, query = "") =>
    (await wrapMcpRoute(async () => NextResponse.json({}, { headers }))(new NextRequest(`${ORIGIN}/api/mcp/projects${query}`))).headers.get("cache-control");
  assert.equal(await header({}), "private, no-store");
  assert.equal(await header({}, "?search=%00"), "private, no-store");
  assert.equal(await header({ "Cache-Control": "no-store" }), "no-store");
});

const stubs = {
  "server-only": {},
  "@/lib/prisma": { __esModule: true, default: {} },
  "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
  "@/lib/flags": stubFlags({ "htpr-9816-mcp-code-mode": true }),
};
const options = { cache: new Map() };
const loadTool = (file) => loadModule(`src/lib/mcp-server/${file}.ts`, stubs, options);

test("tool search routes priority and blockers and is honest about what it cannot do", () => {
  const { MCP_TOOLS } = loadTool("tools/index");
  const { resolvePortableTools } = loadTool("listQueryContract");
  const { CALLER_CATALOG_OPTIONS, selectMcpTools } = loadTool("consolidated-tools");
  const { searchCodeCatalog } = loadTool("code-search");
  const { searchToolCatalog } = loadTool("deferred-tools");
  const catalog = selectMcpTools(resolvePortableTools(MCP_TOOLS), true, {}, CALLER_CATALOG_OPTIONS).filter((tool) => !tool.hidden);
  for (const [query, name, action, hint] of [
    ["make urgent", "hypertask_tasks", "update"],
    ["my blockers", "hypertask_inbox", "list", /waiting_on: "me"/],
    ["list my blockers", "hypertask_inbox", "list", /waiting_on: "me"/],
    ["blockers", "hypertask_inbox", "list", /waiting_on: "me"/],
    ["list blockers", "hypertask_tasks", "links"],
    ["undo delete", "hypertask_tasks", "update", /restore it from Trash/],
    ["import a skill", "hypertask_skills", "import"],
  ]) {
    const { tools: [top], guidance } = searchCodeCatalog(catalog, query, 5);
    assert.deepEqual([top.name, top.matchedActions[0]], [name, action], query);
    assert.equal(searchToolCatalog(catalog, query)[0].name, name, query);
    if (hint) assert.match(guidance, hint, query);
  }
  for (const [query, reason] of [
    ["merge pull request", /merges pull requests/],
    ["recurring task", /makes a ticket repeat/],
    ["import from jira", /third-party integrations/],
  ]) {
    const { tools, guidance } = searchCodeCatalog(catalog, query, 5);
    assert.deepEqual(tools, [], query);
    assert.match(guidance, reason, query);
    assert.deepEqual(searchToolCatalog(catalog, query), [], query);
  }
});
