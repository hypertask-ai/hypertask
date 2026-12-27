const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
const settle = () => new Promise((resolve) => setImmediate(resolve));
const pageRow = (overrides) => ({ id: 1, publicId: "page-1", title: "Page", contentText: "Text", projectId: 15, project: { id: 15, title: "Board" }, parentPageId: null, parentPage: null, updatedAt: new Date("2026-01-01T00:00:00.000Z"), task: null, links: [], ...overrides });

function pageHarness(findMany, searchIndex) {
  const calls = { findMany: [], index: [] };
  const service = loadModule("src/utils/controllers/pages/pageService.ts", {
    "@/lib/prisma": { default: {
      page: { findMany: (args) => { calls.findMany.push(args); return findMany(args); } },
      project: { findMany: async () => [{ id: 15 }] },
    } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/turbopuffer/pageSearch": { searchPagesInTurbopuffer: (args) => { calls.index.push(args); return searchIndex(args); } },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { convertToPlain: (value) => value, deletePageFromTurbopuffer: async () => {}, upsertPageToTurbopuffer: async () => {} },
    "@/utils/helperFunctions/markdownToHtml": { markdownToHtml: (value) => value },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (value) => value },
  });
  return { service, calls };
}

test("getProjectCycleOverview runs project and cycle reads concurrently and returns null when missing", async () => {
  const started = []; const project = deferred(); const cycles = deferred();
  const db = {
    project: { findUnique: () => { started.push("project"); return project.promise; } },
    cycle: { findMany: () => { started.push("cycles"); return cycles.promise; } },
  };
  const { getProjectCycleOverview } = loadModule("src/lib/cycleService.ts", {
    "@/lib/prisma": { default: {} },
    "@/lib/redis": { getRedis: async () => null },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
  });
  const pending = getProjectCycleOverview(15, new Date("2026-01-01T00:00:00Z"), db);
  await settle();
  assert.deepEqual([...started].sort(), ["cycles", "project"]);
  project.resolve(null);
  cycles.resolve([]);
  assert.equal(await pending, null);
});

test("planning route joins project relations and overlaps admin and cycle reads", async () => {
  const started = []; let findFirstArgs; const d = { project: deferred(), admin: deferred(), cycles: deferred() };
  const route = loadModule("src/app/api/projects/planning/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/flags": stubFlags({ "htpr-11134-with-project-access": true }),
    "@/lib/prisma": { default: { project: { findFirst: (args) => { findFirstArgs = args; started.push("project"); return d.project.promise; } } } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/projects/isProjectAdmin": { default: () => { started.push("admin"); return d.admin.promise; } },
    "@/lib/cycleService": { getProjectCycleOverview: () => { started.push("cycles"); return d.cycles.promise; }, setProjectCyclesEnabled: async () => {} },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
  });
  const pending = route.GET({ headers: new Headers(), nextUrl: { searchParams: new URLSearchParams("projectId=15") } });
  await settle();
  assert.deepEqual([...started].sort(), ["admin", "cycles", "project"]);
  assert.equal(findFirstArgs.relationLoadStrategy, "join");
  d.project.resolve({ id: 15, targetDate: null, milestones: [], statusUpdates: [] });
  d.admin.resolve(true);
  d.cycles.resolve({ enabled: true, current: null, next: null });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { success: true, planning: { id: 15, targetDate: null, milestones: [], statusUpdates: [], canManage: true, cycles: { enabled: true, current: null, next: null } } });
});

test("listPages overlaps literal and index reads and skips or narrows the ranked query", async () => {
  const started = []; const literal = deferred(); const index = deferred();
  const h = pageHarness(
    (args) => { if (!args.where.id) { started.push("literal"); return literal.promise; } return Promise.resolve([]); },
    () => { started.push("index"); return index.promise; },
  );
  const pending = h.service.listPages({ projectId: 15, userId: 985, query: "notes" });
  await settle();
  assert.deepEqual([...started].sort(), ["index", "literal"]);
  literal.resolve([pageRow({ id: 31 })]);
  index.resolve([{ id: "31" }]);
  assert.deepEqual((await pending).map((page) => page.id), [31]);
  assert.equal(h.calls.findMany.length, 1);
  const h2 = pageHarness(
    (args) => Promise.resolve([args.where.id ? pageRow({ id: 31 }) : pageRow({ id: 17 })]),
    () => Promise.resolve([{ id: "31" }, { id: "17" }]),
  );
  assert.deepEqual((await h2.service.listPages({ projectId: 15, userId: 985, query: "notes" })).map((page) => page.id), [17, 31]);
  assert.equal(h2.calls.findMany.length, 2);
  assert.deepEqual(h2.calls.findMany[1].where.id, { in: [31] });
});

test("searchPages overlaps literal and index reads and skips or narrows the ranked query", async () => {
  const started = []; const literal = deferred(); const index = deferred();
  const h = pageHarness(
    (args) => { if (!args.where.id) { started.push("literal"); return literal.promise; } return Promise.resolve([]); },
    () => { started.push("index"); return index.promise; },
  );
  const pending = h.service.searchPages({ query: "notes", projectIds: [15], userId: 985 });
  await settle();
  assert.deepEqual([...started].sort(), ["index", "literal"]);
  literal.resolve([pageRow({ id: 31 })]);
  index.resolve([{ id: "31" }]);
  assert.deepEqual((await pending).map((page) => page.id), [31]);
  assert.equal(h.calls.findMany.length, 1);
  const h2 = pageHarness(
    (args) => Promise.resolve([args.where.id ? pageRow({ id: 31 }) : pageRow({ id: 17 })]),
    () => Promise.resolve([{ id: "31" }, { id: "17" }]),
  );
  assert.deepEqual((await h2.service.searchPages({ query: "notes", projectIds: [15], userId: 985 })).map((page) => page.id), [17, 31]);
  assert.equal(h2.calls.findMany.length, 2);
  assert.deepEqual(h2.calls.findMany[1].where.id, { in: [31] });
});
