const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const jsonResponse = { NextResponse: { json: (body, init = {}) => ({ status: init.status ?? 200, body }) } };
const settle = () => new Promise((resolve) => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; }); return { promise, resolve, reject }; }
const wrapper = (ctx) => ({ wrapMcpRoute: (handler) => handler, validateMcpRouteAuth: async () => ctx, checkMcpRouteRateLimit: async () => null });
const base = (prisma, ctx) => ({
  "next/server": jsonResponse,
  "@/lib/mcp/routeWrapper": wrapper(ctx),
  "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
  "@/lib/prisma": { __esModule: true, default: prisma },
  "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: (_write, run) => run(() => {}) },
});

function sectionsHarness({ listQueryError = false } = {}) {
  const started = [];
  const calls = { count: 0, findMany: [], groupBy: [], readList: 0 };
  const gates = { project: deferred(), list: deferred(), groupBy: deferred() };
  const sections = [
    { id: 1, section_title: "Bugs", projectId: 15, visibility: true, deleted: false, ranking: "a", isDone: null, autoAssignUserId: null, autoAssignAgentId: null },
    { id: 2, section_title: "Docs", projectId: 15, visibility: true, deleted: false, ranking: "b", isDone: true, autoAssignUserId: null, autoAssignAgentId: null },
  ];
  const prisma = {
    project: { findFirst: async () => { started.push("project"); return gates.project.promise; } },
    section: { findMany: async (args) => { started.push("findMany"); calls.findMany.push(args); return gates.list.promise; } },
    task: {
      count: async () => { calls.count++; return 99; },
      groupBy: async (args) => {
        started.push("groupBy");
        calls.groupBy.push(args);
        return gates.groupBy.promise;
      },
    },
  };
  const route = loadModule("src/lib/mcp/operations/projects/[projectId]/sections/operation.ts", {
    ...base(prisma, { user: { id: 6 }, agentId: null, teamScope: null }),
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({ ownerId: 6, teamId: null }) },
    "@/lib/mcp/sections/services": { createSection: async () => ({}) },
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/lib/mcp/readListQuery": {
      readListQuery: () => { calls.readList++; return listQueryError ? { error: { status: 400, body: { success: false } } } : { listQuery: null }; },
      tryApplyCollectionQuery: () => null,
    },
  });
  const request = (search = "") => ({ nextUrl: { searchParams: new URLSearchParams(search) }, headers: new Headers(), json: async () => ({}) });
  return { GET: route.GET, calls, request, params: { params: Promise.resolve({ projectId: "15" }) }, started, gates, sections };
}

test("sections GET loads project first then overlaps findMany and groupBy in one wave", async () => {
  const h = sectionsHarness();
  const pending = h.GET(h.request("include_hidden=true&sort=-updatedAt"), h.params);
  await settle();
  assert.deepEqual(h.started, ["project"]);
  h.gates.project.resolve({ id: 15 });
  await settle();
  assert.deepEqual(h.started, ["project", "findMany", "groupBy"]);
  h.gates.list.resolve(h.sections);
  h.gates.groupBy.resolve([{ section: "Bugs", _count: { _all: 3 } }, { section: "Docs", _count: { _all: 1 } }, { section: "Other", _count: { _all: 5 } }]);
  const res = await pending;
  assert.equal(res.status, 200);
  assert.equal(h.calls.count, 0);
  assert.equal(h.calls.groupBy.length, 1);
  assert.deepEqual(h.calls.groupBy[0], { by: ["section"], where: { projectId: 15, status: "Normal", project: { ownerId: 6, teamId: null } }, _count: { _all: true } });
  assert.deepEqual(res.body.sections.map(({ section_title, name, taskCount }) => [section_title, name, taskCount]), [["Bugs", "Bugs", 3], ["Docs", "Docs", 1]]);
  const denied = sectionsHarness({ listQueryError: true });
  const blocked = denied.GET(denied.request("sort=-updatedAt"), denied.params);
  await settle();
  denied.gates.project.resolve(null);
  const missing = await blocked;
  assert.equal(missing.status, 404);
  assert.deepEqual(denied.started, ["project"]);
  assert.equal(denied.calls.findMany.length, 0);
  assert.equal(denied.calls.groupBy.length, 0);
  assert.equal(denied.calls.readList, 0);
});

function projectsHarness() {
  const started = [];
  const calls = {};
  const gates = { count: deferred(), list: deferred() };
  const prisma = { project: {
    count: async (args) => { started.push("count"); calls.count = args; return gates.count.promise; },
    findMany: async (args) => { started.push("findMany"); calls.list = args; return gates.list.promise; },
  } };
  const route = loadModule("src/lib/mcp/operations/projects/operation.ts", {
    ...base(prisma, { user: { id: 6 }, agentId: null, teamScope: { team: true } }),
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { getProjectListingWhere: () => ({ teamId: "allowed" }) },
    "@/lib/mcp/listQuery": { normalizeTaskStatus: () => null, parseNumericCursor: () => null, projectRows: (rows) => rows },
    "@/lib/mcp/listParams": { parseSortOrderParam: () => "asc" },
    "@/lib/mcp/readListQuery": { readListQuery: () => ({ listQuery: null }) },
  });
  return { GET: route.GET, started, calls, gates };
}

test("projects GET overlaps count and findMany with join strategy", async () => {
  const h = projectsHarness();
  const pending = h.GET({ nextUrl: { searchParams: new URLSearchParams("limit=50") } });
  await settle();
  assert.deepEqual([...h.started].sort(), ["count", "findMany"]);
  h.gates.count.resolve(1);
  h.gates.list.resolve([{ id: 15, title: "Board", description: null, name: "board", uniqueIdentifier: null, ownerId: 6, owner: null, status: "Normal", sections: [], section: [], labels: [], createdAt: new Date("2026-01-01"), teamId: "team", _count: { members: 1, tasks: 2 } }]);
  const res = await pending;
  const where = { status: "Normal", AND: [{ teamId: "allowed" }] };
  assert.equal(res.status, 200);
  assert.deepEqual([h.calls.count.where, h.calls.list.where], [where, where]);
  assert.equal(h.calls.list.relationLoadStrategy, "join");
  assert.equal(res.body.total, 1);
  assert.deepEqual(res.body.projects.map((project) => project.id), [15]);
});

