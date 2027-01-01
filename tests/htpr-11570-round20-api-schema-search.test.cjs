const test = require("node:test");
const assert = require("node:assert/strict");
const Ajv2020 = require("ajv/dist/2020");
const addFormats = require("ajv-formats");
const { NextRequest } = require("next/server");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { loadRoute } = require("./helpers/comment-list-route.cjs");
const { load } = require("./task-route-loader.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const spec = require("../src/generated/openapi.json");

const OPS = "src/lib/mcp/operations";
const ORIGIN = "https://app.hypertask.ai";
const reply = async (response) => ({ status: response.status, body: typeof response.json === "function" ? await response.json() : response.body });

function writeRoute(path) {
  const touched = [];
  const miss = (name, value) => async () => (touched.push(name), value);
  const f = fixture();
  f.state.ctx.agentId = null;
  const { POST } = f.load(`${OPS}/${path}/operation.ts`, {
    "@/lib/mcp/routeWrapper": { ...f.mocks["@/lib/mcp/routeWrapper"], withMcpRouteMutationLease: async (_db, _actor, run) => run() },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/mcp/tasks/resolveTask": { findTaskByIdentifier: miss("resolve", null), taskIdentifierErrorResponse: () => null },
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: (_options, run) => run(() => {}) },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null, mcpVisibleAgentSelect: () => ({}) },
    ...Object.fromEntries(["internalTaskWrite", "mappers", "services"].map((name) => [`@/lib/mcp/tasks/${name}`, {}])),
    ...Object.fromEntries(["tasks/moveToDifferentBoard", "assignees/assign", "getMemberAndOwnerForBoard", "agents/boardMembers"].map((name) => [`@/utils/controllers/${name}`, {}])),
    "@/lib/agents/visibility": {},
    "@/lib/prisma": { default: {
      task: { findFirst: miss("task", null), findMany: miss("task", []) },
      user: { findUnique: miss("user", null) },
    } },
  });
  const post = async (body) => reply(await POST(new NextRequest(`${ORIGIN}/api/mcp/${path}`, { method: "POST", body: JSON.stringify(body) })));
  return { post, touched };
}

const BAD_IDS = ["999999999", "12abc", "", 1.5, 0, -1, true, null, [42], 2147483648];

for (const [path, extra, fields] of [
  ["tasks/move", { target_project_id: 15 }, ["task_id", "project_id", "unique_index", "target_project_id", "target_section_id"]],
  ["assignees/assign", { user_id: 6 }, ["task_id", "project_id", "unique_index", "user_id", "user_ids"]],
  ["tasks/delete", {}, ["task_id", "id", "project_id", "unique_index"]],
  ["tasks/archive", {}, ["task_id", "id", "project_id", "unique_index"]],
]) {
  test(`${path} refuses every malformed id before any lookup and still looks up valid ones`, async () => {
    const { post, touched } = writeRoute(path);
    const refused = async (body, field) => {
      const result = await post({ ticket_number: "HTPR-99999999", ...extra, ...body });
      assert.deepEqual([result.status, result.body.code, result.body.field], [400, "invalid_field", field], JSON.stringify(body));
    };
    for (const field of fields) {
      for (const value of BAD_IDS) await refused({ [field]: field === "user_ids" && !Array.isArray(value) ? [6, value] : field === "user_ids" ? "6" : value }, field);
    }
    for (const value of ["", "  ", 42, null]) await refused({ ticket_number: value }, "ticket_number");
    assert.deepEqual(touched, []);
    for (const identifier of [{ task_id: 42 }, { ticket_number: "HTPR-42" }, { ticket_number: "HTPR-42", project_id: 15 }, { unique_index: 42, project_id: 15 }]) {
      touched.length = 0;
      assert.equal((await post({ ...extra, ...identifier })).status, 404, JSON.stringify(identifier));
      assert.ok(touched.length > 0, JSON.stringify(identifier));
    }
  });
}

test("an impossible updated_since is refused by the parser, ticket search and comments", async () => {
  const { parseUpdatedSince } = load("src/lib/mcp/listQuery.ts");
  for (const date of ["2026-02-31", "2025-02-29", "2026-04-31T10:00:00Z", "last-week", ""]) assert.equal(parseUpdatedSince(date), null, date);
  for (const date of ["2024-02-29", "2026-03-10T00:00:00+02:00"]) assert.equal(parseUpdatedSince(date).getTime(), Date.parse(date), date);

  const filter = JSON.stringify({ updated_since: "2026-02-31" });
  const { GET } = fixture().load(`${OPS}/tasks/search/operation.ts`, {
    "@/utils/controllers/search/document": {},
    "@/lib/search/serverOperators": {},
    "@/lib/search/rankedWhere": {},
    "@/lib/mcp/agents": { mcpVisibleAgentSelect: () => ({}), mapVisibleMcpAgent: () => null },
  });
  const search = await reply(await GET(new NextRequest(`${ORIGIN}/api/mcp/tasks/search?q=scope&filter=${encodeURIComponent(filter)}`)));
  assert.deepEqual([search.status, search.body.message], [400, "filter.updated_since must be an ISO datetime"]);

  const comments = loadRoute([]);
  assert.equal((await comments.get({ task_id: "100", filter })).status, 400);
  assert.equal(comments.getQuery(), undefined);
  assert.equal((await comments.get({ task_id: "100", filter: JSON.stringify({ updated_since: "2026-02-28" }) })).status, 200);
});

test("include_activity and agent_invocations take only true or false", async () => {
  const f = fixture();
  f.state.ctx.agentId = null;
  const { GET } = f.load(`${OPS}/inbox/list/operation.ts`, {
    "@/lib/mcp/agents": {},
    "@/utils/controllers/notifications/getAll": { default: async () => ({ status: 200, json: { structuredData: { tabs: [], data: [] }, notifications: [] } }) },
    "@/utils/controllers/notifications/getStructuredInboxForAgent": {},
  });
  const inbox = async (query) => reply(await GET(new NextRequest(`${ORIGIN}/api/mcp/inbox/list?${query}`)));
  for (const value of ["1", "yes", "True", "zzz"]) {
    const comments = loadRoute([]);
    const listed = await reply(await comments.get({ task_id: "100", include_activity: value }));
    assert.deepEqual([listed.status, listed.body.code, listed.body.field], [400, "invalid_field", "include_activity"], value);
    assert.equal(comments.getQuery(), undefined, value);
    for (const query of [`agent_invocations=${value}`, `waiting_on=me&agent_invocations=${value}`]) {
      const { status, body } = await inbox(query);
      assert.deepEqual([status, body.code, body.field], [400, "invalid_field", "agent_invocations"], query);
    }
  }
  for (const params of [{}, { include_activity: "true" }, { include_activity: "false" }]) {
    assert.equal((await loadRoute([]).get({ task_id: "100", ...params })).status, 200, JSON.stringify(params));
  }
  for (const [query, status] of [["", 200], ["agent_invocations=false", 200], ["agent_invocations=true", 403]]) assert.equal((await inbox(query)).status, status, query);
});

test("the published ticket reply accepts a priority name, a priority object and no priority", () => {
  const { schema } = spec.paths["/api/mcp/tasks"].get.responses["200"].content["application/json"];
  const validate = addFormats(new Ajv2020({ strict: false })).compile({ ...schema, components: spec.components });
  const valid = (priority) => validate({ success: true, tasks: [{ id: 42, priority }] });
  for (const priority of ["High", { id: "p-2", priority_index: 2, Priority_Value: "High" }, null]) assert.ok(valid(priority), JSON.stringify(validate.errors));
  for (const priority of [2, { priority_index: "2" }]) assert.equal(valid(priority), false, JSON.stringify(priority));
});

test("tool search refuses token rotation and other unsupported requests, and keeps webhook secrets and blockers", () => {
  const stubs = {
    "server-only": {},
    "@/lib/prisma": { __esModule: true, default: {} },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/lib/flags": stubFlags({ "htpr-9816-mcp-code-mode": true }),
  };
  const options = { cache: new Map() };
  const loadTool = (file) => loadModule(`src/lib/mcp-server/${file}.ts`, stubs, options);
  const { MCP_TOOLS } = loadTool("tools/index");
  const { resolvePortableTools } = loadTool("listQueryContract");
  const { CALLER_CATALOG_OPTIONS, selectMcpTools } = loadTool("consolidated-tools");
  const { searchCodeCatalog } = loadTool("code-search");
  const { searchToolCatalog } = loadTool("deferred-tools");
  const catalog = selectMcpTools(resolvePortableTools(MCP_TOOLS), true, {}, CALLER_CATALOG_OPTIONS).filter(({ hidden, name }) => !hidden && name !== "hypertask_tokens");
  const tokens = ["rotate my agent token", "rotate my bot token", "rotate token", "regenerate api token", "renew agent token", "revoke bot token"];
  for (const [query, reason] of [
    ...tokens.map((query) => [query, /API token management is not available to this caller/]),
    ["pay with credit card", /billing/], ["two factor", /two-factor/], ["enable 2fa", /two-factor/],
    ["create a calendar event", /calendar events/], ["export pdf", /PDF/], ["start a sprint", /sprint/],
  ]) {
    const { tools, guidance } = searchCodeCatalog(catalog, query, 5);
    assert.deepEqual(tools, [], query);
    assert.match(guidance, reason, query);
    assert.deepEqual(searchToolCatalog(catalog, query), [], query);
  }
  for (const [query, name, action] of [
    ["rotate webhook secret", "hypertask_webhooks", "rotate"],
    ["rotate signing secret", "hypertask_webhooks", "rotate"],
    ["who is blocking me", "hypertask_inbox", "list"],
    ["create a ticket to rotate my agent token", "hypertask_tasks", "create"],
  ]) {
    const [top] = searchCodeCatalog(catalog, query, 5).tools;
    assert.deepEqual([top.name, top.matchedActions[0]], [name, action], query);
  }
});
