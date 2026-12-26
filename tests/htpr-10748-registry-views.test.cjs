const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const { viewsListOperation, viewsCreateOperation, viewSettingFields } = loadModule("src/lib/mcp/registry/views.ts", {}, options);
const validation = loadModule("src/lib/mcp-server/validations/view.validation.ts", {}, options);

async function send(method, { query = "", body } = {}) {
  const calls = [];
  const handlers = loadModule("src/lib/mcp/operations/view/operation.ts", {
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash() {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 985 } }),
      readMcpRouteJsonBody: async () => ({ ok: true, body }),
    },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      view: { count: async () => 0, findMany: async (args) => (calls.push(args), []) },
    } },
    "@/utils/controllers/projects/getAllIncludes": { savedViewBoardAccessWhere: () => ({}), getProjectWhere: () => ({}) },
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({}) },
    "@/lib/mcp/views/services": { createView: async (input) => (calls.push(input), { id: "view" }) },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {},
  });
  const response = await handlers[method](new NextRequest(`http://localhost/api/mcp/view?${query}`, { method }));
  return { status: response.status, body: await response.json(), calls };
}

test("MCP and REST views read their fields from the registry", () => {
  assert.equal(validation.ListViewsInputSchema, viewsListOperation.request);
  assert.equal(validation.CreateViewInputSchema, viewsCreateOperation.request);
  assert.equal(validation.getUpdateViewBaseSchema().shape.sorting_stack, viewSettingFields.sorting_stack);
  assert.equal(viewsCreateOperation.restRequest.shape.subtask_setting, viewSettingFields.subtask_setting);
});

test("view list keeps its defaults, caps and exact refusals", async () => {
  const listed = await send("GET", { query: "projectId=15&limit=500&offset=-3&sort_by=&unknown=1" });
  assert.deepEqual(listed.body, { success: true, views: [], total: 0, limit: 100, offset: 0 });
  assert.deepEqual(listed.calls[0].orderBy, { lastUsedAt: "desc" });
  for (const [query, message, details] of [
    ["projectId=0", "project_id must be a positive integer", { field: "project_id", code: "invalid_type" }],
    ["visibility=", "visibility must be Public or Private", { field: "visibility", code: "invalid_value", allowed_values: ["Public", "Private"] }],
  ]) {
    assert.deepEqual(await send("GET", { query }), { status: 400, body: { success: false, error: "Validation error", message, details }, calls: [] });
  }
});

test("view create keeps legacy input and refuses an unknown subtask setting", async () => {
  const { calls: [input] } = await send("POST", { body: { projectId: "15", title: " Bugs ", visibility: "odd", unknown: 1 } });
  assert.deepEqual([input.projectId, input.title, input.visibility, input.setAsDefault], [15, "Bugs", "odd", false]);
  const refused = await send("POST", { body: { project_id: 15, title: "Bugs", subtask_setting: "odd" } });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, "subtask_setting must be None, Parent, Flattened, Card, or Flattened_Card");
});
