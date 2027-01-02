const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { access } = require("./helpers/agent-board-scope.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");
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

async function send(path, method, sent) {
  let handled = 0;
  const route = wrapMcpRoute(async () => {
    handled += 1;
    return Response.json({ success: Boolean(caller) }, { status: caller ? 200 : 401 });
  });
  const body = sent === undefined ? undefined : JSON.stringify(sent);
  const response = await route(new NextRequest(`${ORIGIN}/api/mcp/${path}`, { method, body }));
  return { status: response.status, handled, body: await response.json() };
}

async function assertFieldRefused(path, method, sent, field) {
  const { status, handled, body } = await send(path, method, sent);
  assert.deepEqual([status, body.code, body.field, handled], [400, "invalid_field", field, 0], `${method} ${path} ${field}`);
}

const webhookTargets = [{ project_id: 999999999, url: "https://example.com/x" }, { agent_id: "self", url: "https://example.com/x" }];

test("webhook bodies refuse unknown fields before the board lookup", async () => {
  for (const target of webhookTargets) {
    await assertFieldRefused("webhooks", "POST", { ...target, evnts: ["x"] }, "evnts");
    await assertFieldRefused("webhooks", "POST", { ...target, dry_run: true }, "dry_run");
    assert.equal((await send("webhooks", "POST", target)).handled, 1);
  }
});

test("a signed-out webhook request still answers 401", async () => {
  caller = null;
  for (const target of webhookTargets) assert.equal((await send("webhooks", "POST", { ...target, evnts: ["x"] })).status, 401);
});

test("removing a relation refuses unknown fields and keeps the documented ones", async () => {
  const relation = { source_task_id: 1, target_task_id: 2 };
  await assertFieldRefused("tasks/relations", "DELETE", { ...relation, zz: 1 }, "zz");
  assert.equal((await send("tasks/relations", "DELETE", { ...relation, relation_type: "BlockedBy" })).handled, 1);
});

test("writes without body fields refuse any field and accept an empty body", async () => {
  for (const path of ["drafts/999999999/publish", "view/view-1/apply"]) {
    await assertFieldRefused(path, "POST", { dry_run: true }, "dry_run");
    assert.match((await send(path, "POST", { dry_run: true })).body.error, /This route takes no body fields\.$/);
    for (const sent of [undefined, {}]) assert.equal((await send(path, "POST", sent)).handled, 1, path);
  }
});

test("the board list refuses a limit above 100 before reading boards", async () => {
  const unread = async () => assert.fail("boards were read");
  const { GET } = loadModule("src/lib/mcp/operations/projects/operation.ts", {
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => {} },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (run) => run, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => signedIn },
    "@/lib/prisma": { __esModule: true, default: { project: { count: unread, findMany: unread } } },
    "@/utils/controllers/projects/getAllIncludes": access,
  });
  for (const limit of ["99999", "101", "0"]) {
    assert.equal((await GET(new NextRequest(`${ORIGIN}/api/mcp/projects?limit=${limit}`))).status, 400, limit);
  }
});

test("the board list advertises only the status filter", async () => {
  const filter = spec.paths["/api/mcp/projects"].get.parameters.find(({ name }) => name === "filter").content["application/json"];
  assert.deepEqual([Object.keys(filter.schema.properties), filter.example], [["status"], { status: "Normal" }]);
  const { status, body } = await send("projects?zzbogus=1", "GET");
  assert.equal(status, 400);
  assert.match(body.detail, /filter\.status\.$/);
  assert.doesNotMatch(body.detail, /filter\.(?:section|label|assignee|has_pr|updated_since)/);
});

const toolStubs = {
  "server-only": {},
  "@/lib/prisma": { __esModule: true, default: {} },
  "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
  "@/lib/flags": stubFlags({ "htpr-9816-mcp-code-mode": true }),
};

test("an out of range estimate names the sizes that exist", async () => {
  const { validateCreateTaskBody } = loadModule("src/lib/mcp/tasks/validators.ts", toolStubs);
  const { response } = validateCreateTaskBody({ project_id: 15, title: "Size", description: "Size", estimate: 9 }, null);
  const { message, allowed_values: allowed } = await response.json();
  assert.equal(message, "estimate must be one of 0, 2, 3, 4, 5, 6");
  assert.deepEqual(allowed, [0, 2, 3, 4, 5, 6]);
});

const options = { cache: new Map() };
const loadTool = (file) => loadModule(`src/lib/mcp-server/${file}.ts`, toolStubs, options);
const { CALLER_CATALOG_OPTIONS, selectMcpTools } = loadTool("consolidated-tools");
const portable = loadTool("listQueryContract").resolvePortableTools(loadTool("tools/index").MCP_TOOLS);
const catalogs = [{}, { agent: true, agentRole: "write" }].map((identity) => selectMcpTools(portable, true, identity, CALLER_CATALOG_OPTIONS).filter((tool) => !tool.hidden));
const search = (query) => catalogs.map((catalog) => loadTool("code-search").searchCodeCatalog(catalog, query, 5));

test("requests no tool can do are refused instead of offering another delete", () => {
  for (const [reason, queries] of [
    [/hypertask comment unreact/, ["remove my emoji reaction from a comment", "delete a comment reaction", "add emoji reaction", "unreact"]],
    [/No tool deletes a team/, ["delete a team", "delete the team permanently"]],
    [/No tool transfers ownership/, ["transfer board ownership", "change the owner of the board"]],
    [/No tool deletes a label/, ["delete a label", "delete a label from the board"]],
  ]) {
    for (const query of queries) for (const { tools, guidance } of search(query)) {
      assert.deepEqual(tools, [], query);
      assert.match(guidance, reason, query);
    }
  }
});

test("removing a file never offers to delete its ticket or comment", () => {
  for (const query of ["delete an attachment from a ticket", "remove the screenshot from a comment"]) {
    for (const { tools, guidance } of search(query)) {
      assert.deepEqual(tools.map(({ name }) => name), ["hypertask_attachments"], query);
      assert.match(guidance, /No tool deletes an attachment/, query);
    }
  }
});

test("neighbouring requests keep their tool and action", () => {
  for (const [query, tool, action] of [
    ["unarchive a board", "projects", "archive"],
    ["delete a comment from a ticket", "comments", "delete"],
    ["remove the label from this ticket", "tasks", "update"],
    ["delete this ticket", "tasks", "delete"],
  ]) {
    for (const { tools: [top] } of search(query)) assert.deepEqual([top.name, ...top.matchedActions], [`hypertask_${tool}`, action], query);
  }
  for (const query of ["create a ticket to delete old images", "create a ticket about deleting comments"]) {
    for (const { tools: [top] } of search(query)) assert.equal(top.name, "hypertask_tasks", query);
  }
  for (const { guidance } of search("unarchive a board")) assert.match(guidance, /status: "Normal"/);
});
