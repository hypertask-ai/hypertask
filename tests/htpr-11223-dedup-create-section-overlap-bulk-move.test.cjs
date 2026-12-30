const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settleTurn = () => new Promise((resolve) => setImmediate(resolve));

function gate() {
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  return { open, opened };
}

function createRoute({ section = { id: 9, section_title: "Todo" }, sectionGate, readLastTask = async () => null } = {}) {
  const calls = [];
  const created = [];
  const { POST } = loadModule("src/lib/api/task-writes/create.ts", {
    "./route": { taskWriteRoute: (options) => (body) => options.operation(body, { user: { id: 6 }, session: { userId: 6 } }) },
    "./create-fullscreen": {},
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/auth/sessionUserRecord": {},
    "@/lib/auth/resolveActingAgent": { resolveActingAgent: () => ({ ok: true, agentId: null }) },
    "@/lib/media/inlineAgentImages.server": {},
    "@/lib/ai/humanBoardActivity": { recordHumanBoardActivity: async () => {} },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/projects/archivedBoardTickets": { ArchivedBoardTicketError: class extends Error {}, assertBoardTakesNewTickets: async () => {} },
    "@/utils/generateRank": { default: (last) => last ? `after-${last}` : "first" },
    "@/utils/controllers/tasks/create": { default: async (input) => { created.push(input); return { status: 200, json: { id: 91 } }; } },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      section: { findFirst: async () => { calls.push("section"); await sectionGate?.opened; return section; } },
      task: { findFirst: async (query) => { calls.push("last-task"); return readLastTask(query); } },
    } },
  });
  return { calls, created, request: (extra = {}) => POST({ title: "New", projectId: 15, sectionId: 9, ...extra }) };
}

for (const sectionId of [9, undefined]) {
  test(`an empty column is read once when the column id is ${sectionId}`, async () => {
    const route = createRoute();
    assert.equal((await route.request({ sectionId })).status, 200);
    assert.deepEqual(route.calls, ["section", "last-task"]);
    assert.equal(route.created[0].section, "Todo");
    assert.equal(route.created[0].sectionId, 9);
    assert.equal(route.created[0].ranking, "first");
  });
}

test("the last ticket is looked up while the column check is pending", async () => {
  const sectionGate = gate();
  const route = createRoute({ sectionGate, readLastTask: async () => ({ ranking: "a" }) });
  const pending = route.request();
  await settleTurn();
  const startedBeforeColumnResolved = [...route.calls];
  sectionGate.open();
  assert.equal((await pending).status, 200);
  assert.deepEqual(startedBeforeColumnResolved, ["section", "last-task"]);
  assert.equal(route.created[0].ranking, "after-a");
});

test("a missing column answers 400 even when the last ticket lookup fails", async () => {
  const route = createRoute({ section: null, readLastTask: async () => { throw new Error("Lookup failed"); } });
  const response = await route.request();
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { message: "Section does not belong to this project" });
  assert.deepEqual(route.created, []);
});

test("a failed last ticket lookup on a real column answers 500", async () => {
  const route = createRoute({ readLastTask: async () => { throw new Error("Lookup failed"); } });
  assert.equal((await route.request()).status, 500);
  assert.deepEqual(route.created, []);
});

function bulkMoveRoute({ source = { id: 10 }, section = { id: 20 }, accessGate, readTasks = async () => [] } = {}) {
  const calls = [];
  const { POST } = loadModule("src/lib/api/task-writes/bulk-move-board.ts", {
    "./route": { taskWriteRoute: (options) => (body) => options.operation(body, { session: { userId: 6 }, currentUser: { id: 6 } }) },
    "@/lib/auth/sessionUserRecord": {},
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/tasks/moveToDifferentBoard": { moveTaskToDifferentBoard: async () => { calls.push("move"); return { success: true }; } },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => { calls.push("source"); await accessGate?.opened; return source; } },
      section: { findFirst: async () => { calls.push("section"); await accessGate?.opened; return section; } },
      task: { findMany: async ({ where }) => { calls.push(where.projectId === 20 ? "confirm" : "tasks"); return readTasks(); } },
    } },
  });
  return { calls, request: () => POST({ ids: [1, 2], sourceProjectId: 10, projectId: 20, sectionId: 20 }) };
}

test("source tickets load during access checks and an unmatched selection skips confirmation", async () => {
  const accessGate = gate();
  const route = bulkMoveRoute({ accessGate });
  const pending = route.request();
  await settleTurn();
  const startedBeforeAccessResolved = [...route.calls];
  accessGate.open();
  const response = await pending;
  assert.deepEqual(startedBeforeAccessResolved, ["source", "section", "tasks"]);
  assert.deepEqual(route.calls, ["source", "section", "tasks"]);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.movedIds, []);
  assert.deepEqual(result.failedIds, [1, 2]);
  assert.ok(result.issues.every(({ message }) => message === "Ticket is no longer accessible on the source board."));
});

for (const [missing, message] of [["source", /Source board unavailable/], ["section", /Destination column unavailable/]]) {
  test(`a missing ${missing} answers 404 even when source tickets fail to load`, async () => {
    const route = bulkMoveRoute({ [missing]: null, readTasks: async () => { throw new Error("Load failed"); } });
    const response = await route.request();
    assert.equal(response.status, 404);
    assert.match((await response.json()).message, message);
    assert.ok(!route.calls.includes("move"));
  });
}
