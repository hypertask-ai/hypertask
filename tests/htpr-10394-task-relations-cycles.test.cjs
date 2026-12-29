const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

function matches(row, where) {
  if (!where) return true;
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some((part) => matches(row, part));
    if (key === "AND") return value.every((part) => matches(row, part));
    const actual = row[key];
    if (value && typeof value === "object") {
      if ("in" in value) return value.in.includes(actual);
      return actual !== undefined && matches(actual, value);
    }
    return actual === value;
  });
}

function makeDb() {
  let nextId = 1;
  const relations = [];
  const tasks = [1, 2, 3].map((id) => ({ id, uniqueIndex: id, title: `Task ${id}`, projectId: 15, project: { status: "Normal" } }));
  const rows = (where) => relations.filter((row) => matches(row, where)).map((row) => ({ ...row }));
  return {
    relations,
    task: {
      findMany: async ({ where }) => tasks.filter((task) => matches(task, where)),
      findFirst: async ({ where }) => {
        if (where.id !== undefined) {
          return tasks.some((task) => task.id === where.id)
            ? { id: where.id, parentTaskId: null, subTasks: [] }
            : null;
        }
        return tasks.find((task) => task.uniqueIndex === where.uniqueIndex && task.projectId === where.projectId) ?? null;
      },
    },
    taskRelations: {
      findMany: async ({ where }) => rows(where),
      findFirst: async ({ where }) => rows(where)[0] ?? null,
      create: async ({ data }) => {
        const row = { id: nextId++, ...data };
        relations.push(row);
        return { ...row };
      },
      update: async ({ where, data }) => {
        const row = relations.find((item) => item.id === where.id);
        Object.assign(row, data);
        return { ...row };
      },
      upsert: async ({ where, create, update }) => {
        const key = where.sourceTaskId_targetTaskId;
        const row = relations.find(
          (item) => item.sourceTaskId === key.sourceTaskId && item.targetTaskId === key.targetTaskId,
        );
        if (row) {
          Object.assign(row, update);
          return { ...row };
        }
        const created = { id: nextId++, ...create };
        relations.push(created);
        return { ...created };
      },
    },
  };
}

function mcpPost(db) {
  const operation = load("src/lib/mcp/operations/tasks/relations/operation.ts", {
    "next/server": {
      NextRequest: class {},
      NextResponse: { json: (body, init) => ({ status: init?.status ?? 200, body }) },
    },
    "@/lib/api/refusal": { refusalOf: () => null, refusalResponse: () => null },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 1 }, agentId: null, teamScope: null }),
    },
    "@/lib/prisma": { default: db },
    "@/lib/mcp/boards/links": { buildMcpTaskUrl: () => "" },
    "@/lib/mcp/tasks/resolveTask": {
      findTaskByIdentifier: async (_user, identifier) => ({ id: identifier.task_id }),
      taskIdentifierErrorResponse: () => null,
      validateTaskIdentifier: () => ({ valid: true }),
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });
  return (source, target, relation) =>
    operation.POST({
      json: async () => ({
        source_task_id: source,
        target_task_id: target,
        relation_type: relation,
      }),
    });
}

function controllerAdd(db) {
  const { addRelatedTasks } = load("src/utils/controllers/tasks/addRelatedTasks.ts", {
    "@/lib/prisma": { default: db },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });
  return (current, target, relation) =>
    addRelatedTasks(
      {
        currentTaskId: String(current),
        relatedTasks: [{ projectId: 15, uniqueIndex: target, relationType: relation }],
      },
      1,
    );
}

test("MCP rejects a two-node blocking deadlock in both relation types", async () => {
  const forward = makeDb();
  const postForward = mcpPost(forward);
  assert.equal((await postForward(1, 2, "BlockedTo")).status, 200);
  assert.equal((await postForward(2, 1, "BlockedTo")).status, 400);
  assert.equal(forward.relations.length, 1);

  const reverse = makeDb();
  const postReverse = mcpPost(reverse);
  assert.equal((await postReverse(1, 2, "BlockedBy")).status, 200);
  assert.equal((await postReverse(2, 1, "BlockedBy")).status, 400);
  assert.equal(reverse.relations.length, 1);
});

test("MCP rejects a three-node blocking cycle", async () => {
  const db = makeDb();
  const post = mcpPost(db);
  assert.equal((await post(1, 2, "BlockedTo")).status, 200);
  assert.equal((await post(2, 3, "BlockedTo")).status, 200);
  assert.equal((await post(3, 1, "BlockedTo")).status, 400);
  assert.equal(db.relations.length, 2);
});

test("MCP accepts acyclic blocking chains and non-blocking relations", async () => {
  const db = makeDb();
  const post = mcpPost(db);
  assert.equal((await post(1, 2, "BlockedTo")).status, 200);
  assert.equal((await post(2, 3, "BlockedTo")).status, 200);
  assert.equal((await post(1, 3, "RelatedTo")).status, 200);
  assert.equal((await post(3, 1, "RelatedTo")).status, 200);
  assert.equal(db.relations.length, 4);
});

test("MCP reuses a reverse equivalent blocking relation instead of duplicating it", async () => {
  const db = makeDb();
  const post = mcpPost(db);
  assert.equal((await post(1, 2, "BlockedTo")).status, 200);
  assert.equal((await post(2, 1, "BlockedBy")).status, 200);
  assert.equal(db.relations.length, 1);
  assert.equal(db.relations[0].sourceTaskId, 2);
});

test("controller rejects a two-node blocking deadlock", async () => {
  const db = makeDb();
  const add = controllerAdd(db);
  assert.equal((await add(1, 2, "BlockedTo")).status, 200);
  assert.equal((await add(2, 1, "BlockedTo")).status, 400);
  assert.equal(db.relations.length, 1);
});

test("controller rejects a three-node blocking cycle", async () => {
  const db = makeDb();
  const add = controllerAdd(db);
  assert.equal((await add(1, 2, "BlockedTo")).status, 200);
  assert.equal((await add(2, 3, "BlockedTo")).status, 200);
  assert.equal((await add(3, 1, "BlockedTo")).status, 400);
  assert.equal(db.relations.length, 2);
});

test("controller accepts acyclic blocking chains and non-blocking relations", async () => {
  const db = makeDb();
  const add = controllerAdd(db);
  assert.equal((await add(1, 2, "BlockedTo")).status, 200);
  assert.equal((await add(2, 3, "BlockedTo")).status, 200);
  assert.equal((await add(1, 3, "RelatedTo")).status, 200);
  assert.equal((await add(3, 1, "RelatedTo")).status, 200);
  assert.equal(db.relations.length, 3);
});

test("controller updates a reverse equivalent blocking relation instead of duplicating it", async () => {
  const db = makeDb();
  const add = controllerAdd(db);
  assert.equal((await add(1, 2, "BlockedTo")).status, 200);
  const updated = await add(2, 1, "BlockedBy");
  assert.equal(updated.status, 200);
  assert.equal(updated.json.length, 1);
  assert.equal(db.relations.length, 1);
  assert.equal(db.relations[0].sourceTaskId, 2);
});
