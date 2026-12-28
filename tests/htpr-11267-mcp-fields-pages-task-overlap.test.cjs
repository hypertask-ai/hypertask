const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { NextRequest } = require("next/server");
const { stubModule, reloadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const settle = () => new Promise((resolve) => setImmediate(resolve));
const user = { id: 6, email: "person@example.test" };
const auth = { user, agentId: null, teamScope: null };
let entryId = 0;

function load(context, file, stubs) {
  for (const [specifier, exports] of Object.entries(stubs)) stubModule(context, specifier, exports);
  reloadModule(file);
  context.after(() => reloadModule(file));
  const jiti = require("jiti")(path.join(root, `tests/jiti-htpr-11267-${++entryId}.cjs`), {
    interopDefault: true,
    alias: { "@": path.join(root, "src") },
    cache: false,
  });
  return jiti(path.join(root, file));
}

function resolverModule(context, findTaskByIdentifier) {
  const real = load(context, "src/lib/mcp/tasks/resolveTask.ts", {
    "src/lib/prisma.ts": { default: {} },
    "src/lib/planLimits.ts": { isPlanLimitReachedError: () => false, planLimitResponse: () => null },
    "src/lib/auth/agentScope.ts": {
      recordAgentBoardScopeMiss: () => {},
      withAgentScopeRequest: (_request, run) => run(),
      prepareAgentScope: async () => {},
    },
    "src/utils/controllers/projects/findPrefixAliasTasks.ts": { findPrefixAliasTasks: async () => [] },
    "src/utils/controllers/projects/getAllIncludes.ts": {
      getProjectWhere: () => ({}),
      intersectProjectTeamScope: (where) => where,
    },
  });
  return { ...real, findTaskByIdentifier };
}

function customFields(context, { access, fields }) {
  const events = [];
  const crashes = [];
  const { GET } = load(context, "src/lib/mcp/operations/custom-fields/operation.ts", {
    "src/lib/mcp/agents/readRoleGuard.ts": { requireAgentWriteRole: async () => null },
    "src/lib/mcp/operationCrashReport.ts": { reportMcpOperationCrash: (_request, error) => crashes.push(error.message) },
    "src/lib/mcp/routeWrapper.ts": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => auth,
    },
    "src/lib/mcp/idempotency/idempotentResponse.ts": { withIdempotentResponse: async (_options, run) => run() },
    "src/lib/mcp/tasks/services.ts": {
      validateProjectAccess: async (...args) => {
        events.push(["access", ...args]);
        return access();
      },
    },
    "src/utils/controllers/customFields/index.ts": {
      CustomFieldValidationError: class extends Error {},
      createCustomField: async () => ({}),
      getCustomFieldsForProject: async (...args) => {
        events.push(["fields", ...args]);
        return fields();
      },
    },
  });
  const get = () => GET(new NextRequest("https://app.hypertask.ai/api/mcp/custom-fields?project_id=15"));
  return { get, events, crashes };
}

function pagesList(context, { find = async () => null, access = async () => true, standalone = async () => true }) {
  const events = [];
  const listed = [];
  const resolver = resolverModule(context, async (...args) => {
    events.push("find");
    return find(...args);
  });
  const { GET } = load(context, "src/lib/mcp/operations/pages/list/operation.ts", {
    "src/lib/mcp/operationCrashReport.ts": { reportMcpOperationCrash: () => {} },
    "src/lib/mcp/routeWrapper.ts": { wrapMcpRoute: (handler) => handler },
    "src/lib/mcp/auth.ts": { checkMcpRateLimit: async () => null, validateMcpAuth: async () => auth },
    "src/lib/mcp/tasks/resolveTask.ts": resolver,
    "src/lib/mcp/operations/pages/helpers.ts": {
      canAccessProject: async (projectId) => {
        events.push(`access:${projectId}`);
        return access(projectId);
      },
    },
    "src/utils/controllers/pages/pageService.ts": {
      listPages: async (options) => {
        events.push("list");
        listed.push(options);
        return [{ id: 1 }];
      },
    },
    "src/utils/controllers/pages/standalonePagesEnabled.ts": {
      standalonePagesEnabled: async () => {
        events.push("standalone");
        return standalone();
      },
    },
  });
  const get = (query) => GET(new NextRequest(`https://app.hypertask.ai/api/mcp/pages/list?${query}`));
  return { get, events, listed, resolver };
}

function taskTool(context, find) {
  const calls = [];
  const resolver = resolverModule(context, async (_user, identifier) => {
    calls.push(identifier);
    return find(identifier);
  });
  const { resolveTaskForTool } = load(context, "src/lib/ai/tools/execution.ts", {
    "src/lib/mcp/tasks/resolveTask.ts": resolver,
    "src/lib/mcp/tasks/agentMutationLeaseAdoption.ts": { withAdoptedAgentMutationLease: (_prisma, _actor, run) => run() },
    "src/lib/ai/chatStream/errors.ts": { errorMessage: (error) => error.message },
    "src/lib/ai/tools/readAgentGate.ts": { refuseReadAgentToolCall: async () => null },
  });
  return { resolve: (input) => resolveTaskForTool(user, input), calls, resolver };
}

test("custom fields GET starts access and field reads together", async (context) => {
  const accessGate = Promise.withResolvers();
  const fieldsGate = Promise.withResolvers();
  const route = customFields(context, { access: () => accessGate.promise, fields: () => fieldsGate.promise });
  const pending = route.get();
  await settle();
  assert.deepEqual(route.events, [["access", 15, 6, null, null], ["fields", 15]]);
  fieldsGate.resolve([{ id: "cf-1", name: "Size" }]);
  accessGate.resolve({ error: null });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    projectId: 15,
    customFields: [{ id: "cf-1", name: "Size" }],
  });
});

test("custom fields GET returns the access refusal whether the field read succeeds or fails", async (context) => {
  for (const fields of [async () => [{ id: "cf-1" }], async () => { throw new Error("fields failed"); }]) {
    const route = customFields(context, {
      access: async () => ({ error: { message: "Forbidden", status: 403 } }),
      fields,
    });
    const response = await route.get();
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { success: false, error: "Forbidden" });
    assert.deepEqual(route.crashes, []);
  }
});

test("custom fields GET reports the access failure ahead of the field failure", async (context) => {
  const route = customFields(context, {
    access: async () => { await settle(); throw new Error("access failed"); },
    fields: async () => { throw new Error("fields failed"); },
  });
  assert.equal((await route.get()).status, 500);
  assert.deepEqual(route.crashes, ["access failed"]);
});

test("pages list overlaps the task lookup and still checks access before listing", async (context) => {
  const taskGate = Promise.withResolvers();
  const standaloneGate = Promise.withResolvers();
  const route = pagesList(context, { find: () => taskGate.promise, standalone: () => standaloneGate.promise });
  const pending = route.get("ticket_number=HTPR-42");
  await settle();
  assert.deepEqual(route.events, ["find", "standalone"]);
  taskGate.resolve({ id: 42, projectId: 15 });
  standaloneGate.resolve(false);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { pages: [{ id: 1 }] });
  assert.deepEqual(route.events, ["find", "standalone", "access:15", "list"]);
  assert.deepEqual(route.listed, [
    { taskId: 42, userId: 6, standalonePagesEnabled: false, agentId: null, teamScope: null },
  ]);
});

test("pages list keeps the ambiguous ticket response when the standalone read also fails", async (context) => {
  const route = pagesList(context, {
    find: async () => { await settle(); throw new route.resolver.TaskIdentifierAmbiguityError("HTPR-42"); },
    standalone: async () => { throw new Error("standalone failed"); },
  });
  const response = await route.get("ticket_number=HTPR-42");
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.code, "ambiguous_ticket_number");
  assert.equal(body.field, "ticket_number");
  assert.deepEqual(route.listed, []);
});

test("pages list hides missing and inaccessible tasks even when the standalone read fails", async (context) => {
  const standalone = async () => { throw new Error("standalone failed"); };
  for (const reads of [
    { find: async () => null, standalone },
    { find: async () => ({ id: 42, projectId: 15 }), access: async () => false, standalone },
  ]) {
    const route = pagesList(context, reads);
    const response = await route.get("task_id=42");
    assert.equal(response.status, 404);
    assert.match(JSON.stringify(await response.json()), /Task not found or access denied/);
    assert.deepEqual(route.listed, []);
  }
});

test("pages list overlaps the board access check with the standalone read", async (context) => {
  const accessGate = Promise.withResolvers();
  const standaloneGate = Promise.withResolvers();
  const route = pagesList(context, { access: () => accessGate.promise, standalone: () => standaloneGate.promise });
  const pending = route.get("project_id=15");
  await settle();
  assert.deepEqual(route.events, ["access:15", "standalone"]);
  standaloneGate.resolve(true);
  accessGate.resolve(true);
  assert.equal((await pending).status, 200);
  assert.deepEqual(route.listed, [
    { projectId: 15, userId: 6, standalonePagesEnabled: true, agentId: null, teamScope: null },
  ]);
});

test("pages list keeps the board refusal when the standalone read fails", async (context) => {
  const route = pagesList(context, {
    access: async () => false,
    standalone: async () => { throw new Error("standalone failed"); },
  });
  const response = await route.get("project_id=15");
  assert.equal(response.status, 404);
  assert.match(JSON.stringify(await response.json()), /Project not found/);
  assert.deepEqual(route.listed, []);
});

test("AI task resolution starts ticket and task lookups together", async (context) => {
  const ticketGate = Promise.withResolvers();
  const taskGate = Promise.withResolvers();
  const tool = taskTool(context, (identifier) => identifier.ticket_number ? ticketGate.promise : taskGate.promise);
  const pending = tool.resolve({ task_id: 42, ticket_number: " HTPR-42 ", project_id: 15 });
  await settle();
  assert.deepEqual(tool.calls, [
    { ticket_number: "HTPR-42", project_id: 15 },
    { task_id: 42, project_id: 15 },
  ]);
  taskGate.resolve({ id: 42, projectId: 15 });
  ticketGate.resolve({ id: 42, projectId: 15 });
  assert.deepEqual(await pending, { task: { id: 42, projectId: 15 } });
  assert.equal(tool.calls.length, 2);
});

test("AI task resolution reports ticket ambiguity ahead of a task lookup failure", async (context) => {
  const tool = taskTool(context, async (identifier) => {
    if (!identifier.ticket_number) throw new Error("task failed");
    await settle();
    throw new tool.resolver.TaskIdentifierAmbiguityError("HTPR-42");
  });
  const result = await tool.resolve({ task_id: 42, ticket_number: "HTPR-42" });
  assert.equal(result.task, null);
  assert.match(result.error, /HTPR-42 is ambiguous across accessible projects/);
});

test("AI task resolution falls back to an unscoped task lookup after a scoped miss", async (context) => {
  const tool = taskTool(context, async (identifier) => {
    if (identifier.ticket_number) return { id: 42, projectId: 15 };
    return identifier.project_id ? null : { id: 77, projectId: 16 };
  });
  const result = await tool.resolve({ task_id: 77, ticket_number: "HTPR-42", project_id: 15 });
  assert.deepEqual(tool.calls, [
    { ticket_number: "HTPR-42", project_id: 15 },
    { task_id: 77, project_id: 15 },
    { task_id: 77 },
  ]);
  assert.equal(result.task, null);
  assert.match(result.error, /task_id=77 belongs to project_id=16, not project_id=15/);
});
