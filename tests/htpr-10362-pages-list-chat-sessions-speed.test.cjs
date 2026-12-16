const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise((resolve) => setImmediate(resolve));
const waitFor = async (check, n) => { for (let i = 0; i < 50 && check() < n; i += 1) await settle(); };
const updatedAt = new Date("2026-01-02T00:00:00.000Z");
const task = (id) => ({ id, ticketNumber: `HTPR-${id}`, title: "Task", projectId: 15, uniqueIndex: id });
const basePage = { id: 1, publicId: "page-1", title: "Page", parentPageId: null, parentPage: null, projectId: 15, project: { id: 15, title: "Board" }, updatedAt };

function listPagesHarness(row) {
  const selects = [];
  const service = load("src/utils/controllers/pages/pageService.ts", {
    "@/lib/prisma": { default: { page: { findMany: async (args) => { selects.push(args.select); return [row]; } }, project: { findMany: async () => [{ id: 15 }] } } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/turbopuffer/pageSearch": { searchPagesInTurbopuffer: async () => [] },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { convertToPlain: (value) => value, deletePageFromTurbopuffer: async () => {}, upsertPageToTurbopuffer: async () => {} },
    "@/utils/helperFunctions/markdownToHtml": { markdownToHtml: (value) => value },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (value) => value },
  });
  return { service, selects };
}

test("listPages selects only links or task based on standalonePagesEnabled and returns linkedTasks", async () => {
  const first = task(101), second = task(102);
  const { parentPage: _parentPage, ...expectedPage } = basePage;
  const linked = listPagesHarness({ ...basePage, links: [{ task: first }, { task: second }] });
  const linkedResult = await linked.service.listPages({ projectId: 15, userId: 6, standalonePagesEnabled: true });
  assert.equal(Object.hasOwn(linked.selects[0], "links"), true);
  assert.equal(Object.hasOwn(linked.selects[0], "task"), false);
  assert.deepEqual(linkedResult, [{ ...expectedPage, linkedTasks: [first, second] }]);
  const single = listPagesHarness({ ...basePage, task: first });
  const singleResult = await single.service.listPages({ projectId: 15, userId: 6, standalonePagesEnabled: false });
  assert.equal(Object.hasOwn(single.selects[0], "task"), true);
  assert.equal(Object.hasOwn(single.selects[0], "links"), false);
  assert.deepEqual(singleResult, [{ ...expectedPage, linkedTasks: [first] }]);
});

test("pages list route starts flag lookup alongside task lookup", async () => {
  const started = [], flagArgs = [], flag = deferred(), find = deferred();
  let listArgs;
  const GET = load("src/app/api/pages/list/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 6 }) },
    "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
    "@/lib/parsePositiveInt": { parsePositiveInt: (value) => (/^\d+$/.test(value ?? "") ? Number(value) : null) },
    "@/utils/controllers/pages/standalonePagesEnabled": { standalonePagesEnabled: (userId) => { flagArgs.push(userId); started.push("flag"); return flag.promise; } },
    "@/utils/controllers/pages/pageService": { listPages: async (args) => { listArgs = args; return []; } },
    "@/lib/prisma": { default: { task: { findFirst: () => { started.push("task"); return find.promise; } } } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  }).GET;
  const pending = GET({ headers: new Headers(), nextUrl: { searchParams: new URLSearchParams("task_id=101") } });
  await waitFor(() => started.length, 2);
  assert.deepEqual([...started].sort(), ["flag", "task"]);
  find.resolve({ id: 101 });
  flag.resolve(true);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { pages: [] });
  assert.deepEqual(flagArgs, [6]);
  assert.equal(listArgs.standalonePagesEnabled, true);
});

function sessionsRoute(started, d, sidebarProjectId, findFirstArgs) {
  return load("src/app/api/ai-chat/all-sessions/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 6 }) },
    "@/lib/agents/chatContentScope": { chatAudienceWhere: () => ({}) },
    "@/lib/ai/chatStream/ticketGroups": { hydrateChatTicketMessages: async (session) => session },
    "@/lib/agents/chatAccess": { sidebarChatProjectId: () => sidebarProjectId, loadSidebarChatRequest: async () => ({ ok: true }) },
    "@/lib/redis": { getRedis: async () => ({ get: async () => null, set: () => { started.push("set"); return d.set.promise; } }) },
    "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
    "@/lib/api/response": { unauthorized: () => ({ status: 401 }) },
    "@/lib/prisma": { default: { chatSession: {
      findMany: (args) => { if (!args.relationLoadStrategy) return Promise.resolve([{ id: "s1" }, { id: "s2" }]); started.push("rows"); return d.rows.promise; },
      findFirst: (args) => { if (findFirstArgs) findFirstArgs.push(args); return d.session.promise; },
    } } },
  }).GET;
}

test("all-sessions overlaps cache write with page rows query", async () => {
  const started = [], d = { rows: deferred(), set: deferred() };
  const pending = sessionsRoute(started, d, undefined, null)({ headers: new Headers(), url: "http://test/api/ai-chat/all-sessions?compat=htpr-6924&limit=1" });
  await waitFor(() => started.length, 2);
  assert.deepEqual([...started].sort(), ["rows", "set"]);
  d.set.resolve("OK");
  d.rows.resolve([{ id: "s1", createdAt: updatedAt, updatedAt, userId: 6, taskId: null, projectId: null, agentId: null, teamId: null, title: "Chat", _count: { messages: 2 } }]);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.body.sessions[0].hasMessages, true);
  assert.equal(typeof response.body.nextCursor, "string");
});

test("all-sessions sidebar lookup joins its relations", async () => {
  const started = [], findFirstArgs = [], d = { rows: deferred(), set: deferred(), session: deferred() };
  const pending = sessionsRoute(started, d, "15", findFirstArgs)({ headers: new Headers(), url: "http://test/api/ai-chat/all-sessions?sessionId=123e4567-e89b-12d3-a456-426614174000" });
  await waitFor(() => findFirstArgs.length, 1);
  assert.equal(findFirstArgs[0].relationLoadStrategy, "join");
  d.session.resolve(null);
  const response = await pending;
  assert.equal(response.status, 404);
});
