const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const nextTick = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function loadRelations({ findTaskByIdentifier, wouldCreateBlockingCycle, taskRelations = {} }) {
  const crashes = [];
  const operation = loadModule("src/lib/mcp/operations/tasks/relations/operation.ts", {
    "next/server": {
      NextRequest: class {},
      NextResponse: { json: (body, init) => ({ status: init?.status ?? 200, body }) },
    },
    "@/lib/api/refusal": { refusalOf: () => null, refusalResponse: () => null },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => crashes.push(error) },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 1 }, agentId: null, teamScope: null }),
    },
    "@/lib/prisma": { default: { taskRelations } },
    "@/lib/mcp/boards/links": { buildMcpTaskUrl: () => "" },
    "@/lib/mcp/tasks/relationType": { normalizeTaskRelationType: (value) => value },
    "@/lib/tasks/blockingRelationCycle": {
      isBlockingRelationType: (value) => value !== "RelatedTo",
      sameBlockingEdge: () => false,
      wouldCreateBlockingCycle,
    },
    "@/lib/mcp/tasks/resolveTask": {
      findTaskByIdentifier,
      taskIdentifierErrorResponse: (error, field) => ({ status: 400, body: { field, error: error.message } }),
      validateTaskIdentifier: () => ({ valid: true }),
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });
  return { operation, crashes };
}

const relationRequest = () => ({
  json: async () => ({ source_task_id: 1, target_task_id: 2, relation_type: "BlockedTo" }),
});

for (const method of ["POST", "DELETE"]) {
  test(`${method} overlaps both task lookups and reports the source error first`, async () => {
    const lookups = { 1: deferred(), 2: deferred() };
    const started = [];
    const { operation } = loadRelations({
      findTaskByIdentifier: (_user, identifier) => {
        started.push(identifier.task_id);
        return lookups[identifier.task_id].promise;
      },
    });

    const pending = operation[method](relationRequest());
    await nextTick();
    const startedBeforeSettling = [...started];
    lookups[2].reject(new Error("target ambiguous"));
    await nextTick();
    lookups[1].reject(new Error("source ambiguous"));

    const response = await pending;
    assert.deepEqual(startedBeforeSettling, [1, 2]);
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, { field: "source_ticket_number", error: "source ambiguous" });
  });
}

test("POST overlaps the cycle check and pair read and refuses a cycle ahead of a read failure", async () => {
  const cycle = deferred();
  const pairRows = deferred();
  const started = [];
  const writes = [];
  const { operation, crashes } = loadRelations({
    findTaskByIdentifier: async (_user, identifier) => ({ id: identifier.task_id }),
    wouldCreateBlockingCycle: () => {
      started.push("cycle");
      return cycle.promise;
    },
    taskRelations: {
      findMany: () => {
        started.push("pairRows");
        return pairRows.promise;
      },
      update: async () => writes.push("update"),
      upsert: async () => writes.push("upsert"),
    },
  });

  const pending = operation.POST(relationRequest());
  await nextTick();
  const startedBeforeSettling = [...started];
  pairRows.reject(new Error("pair read failed"));
  await nextTick();
  cycle.resolve(true);

  const response = await pending;
  assert.deepEqual(startedBeforeSettling, ["cycle", "pairRows"]);
  assert.equal(response.status, 400);
  assert.deepEqual(response.body, {
    success: false,
    error: "Blocking relation would create a dependency cycle",
  });
  assert.deepEqual(crashes, []);
  assert.deepEqual(writes, []);
});
