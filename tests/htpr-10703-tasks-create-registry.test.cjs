const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const { tasksCreateOperation } = loadModule("src/lib/mcp/registry/tasks-create.ts", {}, options);
const { getCreateTaskInputSchema, CreateTaskInputSchema } = loadModule("src/lib/mcp-server/validations/task.validation.ts", {}, options);
const validators = loadModule("src/lib/mcp/tasks/validators.ts", {}, options);

function createRoute(createTask) {
  return loadModule("src/lib/mcp/operations/tasks/create/operation.ts", {
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 1 } }),
      checkMcpRouteRateLimit: async () => null,
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: request.body }),
    },
    "@/lib/mcp/tasks/validators": validators,
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: async () => ({ project: { uniqueIdentifier: "X", teamId: 1 } }),
      getSectionForTask: async () => ({ section: { id: 5, section_title: "To do" } }),
      validateParentTask: async () => ({}),
      validateProjectMemberIds: async () => ({ invalidIds: [] }),
      createTask,
    },
    "@/lib/mcp/tasks/mappers": { mapTaskToDetail: (task) => task },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => true },
    "@/lib/flags": { isFeatureEnabled: async () => false },
    "@/lib/prisma": { __esModule: true, default: {} },
  }).POST;
}

async function post(body, createTask = async () => ({ id: 1 })) {
  const response = await createRoute(createTask)({ body: { project_id: 7, title: "t", ...body }, headers: { get: () => null } });
  return { status: response.status, body: await response.json() };
}

test("the MCP tool and REST schemas share the registry fields", () => {
  const { attachments, ...mcpFields } = getCreateTaskInputSchema().shape;
  assert.ok(attachments);
  assert.deepEqual(Object.keys(mcpFields), Object.keys(tasksCreateOperation.request.shape));
  for (const [name, schema] of Object.entries(mcpFields)) assert.equal(schema, tasksCreateOperation.request.shape[name], name);
  for (const field of ["dry_run", "images", "assignee_ids"]) {
    assert.equal(CreateTaskInputSchema.safeParse({ project_id: 7, title: "t", [field]: [] }).success, false, field);
  }
  assert.equal(`${tasksCreateOperation.method} ${tasksCreateOperation.path}`, "POST /api/mcp/tasks/create");
});

test("a dry run keeps assignee_ids and matches the response schema", async () => {
  const { status, body } = await post({ dry_run: true, assignee_ids: [6] });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.would.assignee_ids, [6]);
  assert.equal(tasksCreateOperation.response.safeParse(body).success, true);
});

test("a real create assigns the union of assignee and assignee_ids", async () => {
  const writes = [];
  const { status } = await post({ assignee: [5, 6], assignee_ids: [6, 7] }, async (data) => writes.push(data) && { id: 1 });
  assert.equal(status, 200);
  assert.deepEqual(writes[0].assigneeIds, [5, 6, 7]);
});

test("legacy assignee, priority names, null fields and unknown fields still work", async () => {
  const { status, body } = await post({ dry_run: true, assignee: [6], assignee_ids: null, priority: " High ", due_date: null, client_version: "old" });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.would.assignee_ids, [6]);
  assert.equal(body.would.priority, 2);
});

test("a malformed assignee_ids names the field the caller sent", async () => {
  const { status, body } = await post({ assignee_ids: ["6"] });
  assert.equal(status, 400);
  assert.deepEqual(body.details, { field: "assignee_ids", code: "invalid_element" });
});

test("an unexpected failure hides its message and returns a correlation id", async () => {
  const { status, body } = await post({}, async () => { throw new Error("password=secret"); });
  assert.equal(status, 500);
  assert.doesNotMatch(JSON.stringify(body), /secret/);
  assert.ok(body.correlationId);
});
