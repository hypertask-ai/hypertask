const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const defer = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const flush = () => new Promise((r) => setImmediate(r));
const request = (query = "") => ({ nextUrl: { searchParams: new URLSearchParams(query) } });
const nextServer = { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } };
const refusal = { refusalOf: () => null, refusalResponse: () => null };
const crash = { reportMcpOperationCrash: () => {} };
const includes = { ["getProject" + "Where"]: () => ({}) };
test("related tasks skips identifier lookup, overlaps project access, joins and skips empty scope query", async () => {
  const started = [];
  const calls = { findFirst: [], findMany: [] };
  const projects = defer();
  const source = defer();
  let identifierCalls = 0;
  const prisma = {
    project: { findMany: () => { started.push("project"); return projects.promise; } },
    task: {
      findFirst: (args) => { started.push("task"); calls.findFirst.push(args); return source.promise; },
      findMany: (args) => { calls.findMany.push(args); return Promise.resolve([]); },
    },
  };
  const { handleRelatedTasksGet } = load("src/lib/mcp/tasks/relatedTasks.ts", {
    "next/server": nextServer, "@/lib/api/refusal": refusal, "@/lib/mcp/operationCrashReport": crash,
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => {} }, "@/lib/prisma": { default: prisma },
    "@/lib/mcp/tasks/resolveTask": { findTaskByIdentifier: async () => { identifierCalls += 1; return { id: 42 }; }, taskIdentifierErrorResponse: () => null },
    "@/utils/controllers/projects/getAllIncludes": includes,
    "@/utils/controllers/turbopuffer/turbopufferHelper": { convertToPlain: (text) => text, searchTasks: async () => [] },
  });
  const pending = handleRelatedTasksGet(
    request(),
    { user: { id: 6 }, agentId: "agent-1", teamScope: null },
    { taskId: 42, limit: 5, resolvedTaskId: true },
    { searchTasks: async () => [] }
  );
  await flush();
  assert.deepEqual(started, ["project", "task"]);
  assert.equal(identifierCalls, 0);
  projects.resolve([{ id: 15 }]);
  source.resolve({ title: "Source", description_: null });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { success: true, related: [] });
  assert.equal(calls.findFirst[0].relationLoadStrategy, "join");
  assert.equal(calls.findMany.length, 0);
});
test("my tasks summary launches totals, overdue and joined rows in one wave", async () => {
  const started = [];
  const totals = defer();
  const overdue = defer();
  const rows = defer();
  const groupByCalls = [];
  const findManyCalls = [];
  const db = {
    project: { findMany: async () => [{ id: 15, title: "Board", name: "board" }] },
    section: { findMany: async () => [] },
    task: {
      groupBy: (args) => { started.push("groupBy"); groupByCalls.push(args); return args.where.dueDate ? overdue.promise : totals.promise; },
      findMany: (args) => { started.push("findMany"); findManyCalls.push(args); return rows.promise; },
    },
  };
  const { getMyTasksSummary } = load("src/lib/mcp/tasks/myTasksSummary.ts", {
    "@/lib/prisma": { default: {} }, "@/utils/controllers/projects/getAllIncludes": includes,
    "@/lib/mcp/boards/links": { buildMcpTaskUrl: () => "https://app.hypertask.ai/detail/project-15/1" },
    "@/lib/mcp/boards/columnRole": { columnRole: () => null },
  });
  const pending = getMyTasksSummary({ userId: 6, includeTasks: true, limit: 2, db, now: new Date("2026-08-06T00:00:00Z") });
  await flush();
  assert.deepEqual(started, ["groupBy", "groupBy", "findMany"]);
  totals.resolve([{ projectId: 15, _count: { _all: 1 } }]);
  overdue.resolve([]);
  rows.resolve([]);
  const result = await pending;
  assert.equal(result.success, true);
  assert.equal(result.total, 1);
  assert.equal(groupByCalls.length, 2);
  assert.equal(findManyCalls[0].relationLoadStrategy, "join");
  assert.equal(findManyCalls[0].take, 2);
});
test("task tree builds root and children without re-querying task findFirst", async () => {
  const firstCalls = [];
  const manyCalls = [];
  const children = {
    42: [{ id: 43, ticketNumber: "HT-43", title: "Child", uniqueIndex: 2 }],
    43: [{ id: 44, ticketNumber: null, title: "Grandchild", uniqueIndex: null }],
  };
  const prisma = {
    task: {
      findFirst: async (args) => { firstCalls.push(args); return { id: 42, parentTaskId: null, ticketNumber: "HT-42", title: "Root", uniqueIndex: 1 }; },
      findMany: async (args) => { manyCalls.push(args); return children[args.where.parentTaskId] ?? []; },
    },
  };
  const { GET } = load("src/lib/mcp/operations/tasks/tree/operation.ts", {
    "next/server": nextServer, "@/lib/mcp-server/utils/errors": { ApiError: class ApiError extends Error {} },
    "@/lib/api/refusal": refusal, "@/lib/mcp/operationCrashReport": crash,
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/tasks/resolveTask": { findTaskByIdentifier: async () => ({ id: 42, projectId: 15 }), taskIdentifierErrorResponse: () => null },
    "@/utils/controllers/projects/getAllIncludes": includes,
  });
  const response = await GET(request("task_id=42&depth=2"));
  assert.equal(response.status, 200);
  assert.equal(firstCalls.length, 1);
  assert.deepEqual(firstCalls[0].select, { id: true, parentTaskId: true, ticketNumber: true, title: true, uniqueIndex: true });
  assert.equal(manyCalls.length, 2);
  assert.ok(manyCalls.every((call) => call.select.id && call.select.ticketNumber && call.select.title && call.select.uniqueIndex));
  assert.deepEqual(response.body.tree, {
    id: 42, ticketNumber: "HT-42", title: "Root", uniqueIndex: 1,
    children: [{
      id: 43, ticketNumber: "HT-43", title: "Child", uniqueIndex: 2,
      children: [{ id: 44, title: "Grandchild" }],
    }],
  });
});
