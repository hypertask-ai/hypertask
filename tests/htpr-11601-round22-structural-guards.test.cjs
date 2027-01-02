const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { access } = require("./helpers/agent-board-scope.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");
const routeTable = require("../src/generated/mcp-routes.json");
const spec = require("../src/generated/openapi.json");

const ORIGIN = "https://app.hypertask.ai";
const signedIn = { user: { id: 6 }, agentId: null, teamScope: null };
let caller = signedIn;
test.beforeEach(() => { caller = signedIn; });

const { wrapMcpRoute } = loadModule("src/lib/mcp/routeWrapper.ts", {
  "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
  "@/lib/api/refusal": { refusalOf: () => null },
  "@/lib/aiFeedback/automatic": { queueRestFailure: () => {} },
  "@/lib/mcp/auth": { checkMcpRateLimit: async () => null, validateMcpAuth: async () => caller, validateManagementOrSessionAuth: async () => caller },
  "@/lib/mcp/tasks/agentMutationLeaseAdoption": {},
  "./operationCrashReport": { reportMcpOperationCrash: () => {}, reportUnexplainedMcpServerError: () => {} },
});

async function send(path, method = "GET", sent = undefined, contentType = "application/json") {
  let handled = 0;
  const handler = async (request) => {
    handled += 1;
    return Response.json({ received: method === "GET" ? null : await request.text() }, { status: caller ? 200 : 401 });
  };
  const init = sent === undefined ? { method } : { method, headers: { "Content-Type": contentType }, body: JSON.stringify(sent) };
  const response = await wrapMcpRoute(handler)(new NextRequest(`${ORIGIN}${path}`, init));
  return { status: response.status, handled, body: await response.json() };
}

const jsonBodies = Object.entries(spec.paths).flatMap(([template, item]) =>
  ["post", "patch", "put", "delete"].flatMap((verb) => {
    const schema = item[verb]?.requestBody?.content?.["application/json"]?.schema;
    return schema && !item[verb]["x-internal"] ? [{ template, method: verb.toUpperCase(), schema }] : [];
  }));
const acceptedBy = ({ template, method }) => routeTable[template]?.body?.[method];

test("every documented write is guarded centrally, strict already, or listed here", () => {
  const unguarded = jsonBodies
    .filter((route) => !acceptedBy(route) && route.schema.additionalProperties !== false)
    .map(({ template, method }) => `${method} ${template.replace("/api/mcp/", "")}`);
  const freeForm = ["agents/runs/{id}/activities", "agents/runtime-heartbeat"];
  assert.deepEqual(unguarded.sort(), [
    ...freeForm, "assignees/assign", "comments", "custom-fields/value",
    "inbox/archive", "inbox/seen", "inbox/unarchive", "pages/create", "tasks/archive", "tasks/batch", "tasks/create",
    "tasks/delete", "tasks/follow", "tasks/lease/claim", "tasks/move", "tasks/session", "tasks/update", "tasks/waiting-on",
    "time/log",
  ].map((path) => `POST ${path}`).sort());
});

test("an unknown body field answers 400 before the write and a documented body arrives unread", async () => {
  const guarded = jsonBodies.filter(acceptedBy);
  assert.ok(guarded.length >= 55, String(guarded.length));
  for (const route of guarded) {
    const { method, schema } = route;
    const path = route.template.replace(/\{[^}]+\}/g, "1");
    for (const field of ["dry_run", "bogus"].filter((name) => !acceptedBy(route).includes(name))) {
      const refused = await send(path, method, { [field]: true });
      assert.deepEqual([refused.status, refused.body.code, refused.body.field, refused.handled], [400, "invalid_field", field, 0], `${method} ${path}`);
    }
    const names = (schema.anyOf ?? [schema]).flatMap(({ properties }) => Object.keys(properties));
    const documented = Object.fromEntries(names.map((name) => [name, "x"]));
    const passed = await send(path, method, documented);
    assert.deepEqual([passed.status, passed.body.received], [200, JSON.stringify(documented)], `${method} ${path}`);
  }
});

test("the guard covers the v1 alias, keeps client fields and leaves sign-in errors and uploads to the route", async () => {
  assert.equal((await send("/api/v1/projects/archive", "POST", { project_id: 15, dry_run: true })).status, 400);
  for (const [path, method, sent] of [
    ["pages/update", "POST", { id: 1 }], ["projects/15/members", "POST", { projectId: 15 }], ["teams/1/boards", "POST", { source_summary: "x" }], ["view/1", "PATCH", { board_empty_sections: "show" }],
  ]) assert.equal((await send(`/api/mcp/${path}`, method, sent)).handled, 1, path);
  assert.equal((await send("/api/mcp/projects/archive", "POST", { bogus: 1 }, "multipart/form-data; boundary=x")).handled, 1);
  caller = null;
  for (const path of ["projects/archive", "admin/keys", "agents/create"]) {
    const { status, handled } = await send(`/api/mcp/${path}`, "POST", { bogus: 1 });
    assert.deepEqual([status, handled], [401, 1], path);
  }
});

const filterForms = (key) => [`filter.${key}=x`, `filter=${encodeURIComponent(JSON.stringify({ [key]: "x" }))}`];

test("comments refuse filters they do not apply", async () => {
  for (const query of [...filterForms("status"), ...filterForms("label")]) {
    const { status, body, handled } = await send(`/api/mcp/comments?task_id=1&${query}`);
    assert.deepEqual([status, body.code, handled], [400, "invalid_field", 0], query);
    assert.match(body.detail, /^Unknown filter key "(?:status|label)"\. Use one of: updated_since$/);
  }
  assert.equal((await send("/api/mcp/comments?task_id=1&filter.updated_since=2026-12-01")).handled, 1);
});

test("boards, sections and labels refuse filters they do not apply before listing", async () => {
  const listed = [];
  const rows = (name) => ({ findMany: async () => (listed.push(name), []), count: async () => 0, groupBy: async () => [], findFirst: async () => ({ id: 15 }) });
  const stubs = {
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => {} },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: (_write, run) => run(() => {}) },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (run) => run, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => signedIn },
    "@/lib/mcp/sections/services": { createSection: async () => ({}) },
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({ error: null }) },
    "@/lib/prisma": { __esModule: true, default: { project: rows("project"), section: rows("section"), label: rows("label"), task: rows("task") } },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/utils/controllers/projects/getAllIncludes": access,
  };
  for (const [path, file, key, supported] of [
    ["projects", "projects", "updated_since", "status"],
    ["projects/15/sections", "projects/[projectId]/sections", "assignee", "status, section, updated_since"],
    ["projects/15/labels", "projects/[projectId]/labels", "has_pr", "status, section, updated_since"],
  ]) {
    const { GET } = loadModule(`src/lib/mcp/operations/${file}/operation.ts`, stubs);
    for (const query of filterForms(key)) {
      const response = await GET(new NextRequest(`${ORIGIN}/api/mcp/${path}?${query}`), { params: Promise.resolve({ projectId: "15" }) });
      assert.equal(response.status, 400, `${path}?${query}`);
      assert.equal((await response.json()).message, `Unknown filter key "${key}". Use one of: ${supported}`);
    }
  }
  assert.deepEqual(listed, []);
});

const toolStubs = { "server-only": {}, "@/lib/prisma": { __esModule: true, default: {} }, "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
  "@/lib/flags": stubFlags({ "htpr-9816-mcp-code-mode": true }),
};
const toolOptions = { cache: new Map() };
const loadTool = (file) => loadModule(`src/lib/mcp-server/${file}.ts`, toolStubs, toolOptions);

function toolCatalog(dispatched = []) {
  const { CALLER_CATALOG_OPTIONS, selectMcpTools } = loadTool("consolidated-tools");
  const tools = loadTool("listQueryContract").resolvePortableTools(loadTool("tools/index").MCP_TOOLS);
  const recorded = tools.map((tool) => ({ ...tool, execute: async (args) => { dispatched.push(args); return JSON.stringify({ success: true }); } }));
  return selectMcpTools(recorded, true, { agent: true }, CALLER_CATALOG_OPTIONS);
}

test("report, decision and draft actions refuse fields of other actions", async () => {
  const dispatched = [];
  const catalog = toolCatalog(dispatched);
  const { executeToolResult } = loadTool("tool-response");
  const call = async (name, action, input) =>
    (await executeToolResult(catalog.find((tool) => tool.name === name), { action, input }, "token")).content[0].text;
  for (const [name, action, input, field, value] of [
    ["hypertask_reports", "velocity", { project_id: 15 }, "title", "x"],
    ["hypertask_decisions", "list", { task_id: 1 }, "question", "x"],
    ["hypertask_decisions", "list", { task_id: 1 }, "options", ["a", "b"]],
    ["hypertask_drafts", "list", { task_id: 1 }, "text", "x"],
  ]) {
    dispatched.length = 0;
    assert.match(await call(name, action, { ...input, [field]: value }), new RegExp(`^Remove unsupported fields ${field} from input;`));
    assert.equal(dispatched.length, 0, `${name} ${action} ${field}`);
    await call(name, action, input);
    assert.equal(dispatched.length, 1, `${name} ${action}`);
  }
});

test("tool search says no tool sends Slack messages", () => {
  const visible = toolCatalog().filter((tool) => !tool.hidden);
  for (const query of ["send slack message", "send a message to slack", "post a slack message"]) {
    const { tools, guidance } = loadTool("code-search").searchCodeCatalog(visible, query, 5);
    assert.deepEqual(tools, [], query);
    assert.match(guidance, /No tool sends Slack messages/, query);
  }
});
