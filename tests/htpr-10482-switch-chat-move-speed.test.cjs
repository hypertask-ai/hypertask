const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function gate(count) {
  const started = [];
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  const timer = setTimeout(release, 300);
  timer.unref?.();
  return { started, call(name, value) {
    started.push(name);
    if (started.length === count) { clearTimeout(timer); release(); }
    return ready.then(() => value);
  } };
}

test("HTPR-10482: view switch joins relations and starts its three writes together", async () => {
  const writes = gate(3);
  let outerArgs; let txArgs;
  const view = { project_view: { id: "pv", projectId: 15, default_view_id: "default" } };
  const tx = {
    view: {
      findFirst: async (args) => { txArgs = args; return view; },
      update: async () => writes.call("update", {}),
    },
    user_Project_View: { upsert: async () => writes.call("upsert", { unsavedViewId: null }) },
    view_Last_Used: { upsert: async () => writes.call("lastUsed", {}) },
  };
  const loaded = loadModule("src/lib/api/project-writes/views/switch-view.ts", {
    "@/lib/prisma": { default: {
      view: { findFirst: async (args) => { outerArgs = args; return view; } },
      $transaction: async (run) => run(tx),
    } },
    "@/lib/api/task-writes/route": { taskWriteRoute: (options) => (body) => options.operation(body, { userId: 1 }) },
    "./response": { viewWriteJson: (body, status) => ({ status, body }) },
    "@/utils/controllers/projects/getAllIncludes": { savedViewBoardAccessWhere: () => ({}) },
    "@/utils/controllers/projects/views/boardFilterWriteLock": { acquireBoardFilterWriteLock: async () => {} },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": { default: async () => ({}) },
  });
  const response = await loaded.POST({ projectId: 15, newViewId: "view" });
  assert.equal(response.status, 200);
  assert.equal(outerArgs.relationLoadStrategy, "join");
  assert.equal(txArgs.relationLoadStrategy, "join");
  assert.deepEqual(writes.started, ["upsert", "update", "lastUsed"]);
});

test("HTPR-10482: agent chat open overlaps team id lookups", async () => {
  const reads = gate(2);
  const prisma = {
    agent: { findFirst: async () => ({ id: "a", displayName: "Agent", userId: 2, crossTeamHomeTeamId: null }) },
    chatSession: {
      findUnique: async () => null,
      upsert: async () => ({ id: "s", teamId: "t" }),
      updateMany: async () => ({ count: 0 }),
    },
  };
  const loaded = loadModule("src/lib/agents/chatService.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
    "@/utils/controllers/agents/boardMembers": { getAgentTeamIds: () => reads.call("teams", new Map([["a", "t"]])) },
    "./chatAccess": {
      loadSidebarChatAgent: async () => true,
      loadUserAgentChatSession: async () => ({ ok: true, session: { id: "s" }, agentId: "a" }),
      ensureChatParticipant: async () => {},
      userTeamIds: () => reads.call("userTeams", ["t"]),
    },
  });
  const opened = await loaded.openAgentChat({ userId: 1, agentId: "a" });
  assert.equal(opened.ok, true);
  assert.deepEqual(reads.started, ["teams", "userTeams"]);
});

test("HTPR-10482: bulk board move overlaps precondition reads and keeps source 404 first", async () => {
  const reads = gate(2);
  let source = { id: 10 }; let section = { id: 20 };
  const prisma = {
    project: { findFirst: async () => reads.call("project", source) },
    section: { findFirst: async () => reads.call("section", section) },
    task: { findMany: async () => [], findFirst: async () => null },
  };
  const loaded = loadModule("src/lib/api/task-writes/bulk-move-board.ts", {
    "./route": { taskWriteRoute: (options) => (body) => options.operation(body, { session: { userId: 6, teamScope: null }, currentUser: { id: 6 } }) },
    "@/lib/auth/sessionUserRecord": {},
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/api/errorMessage": { toErrorMessage: (error) => String(error) },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/lib/kanbanBulkSelection": { BULK_MOVE_BOARD_LIMIT: 500 },
  });
  const body = { ids: [1], sourceProjectId: 10, projectId: 20, sectionId: 20 };
  assert.equal((await loaded.POST(body)).status, 200);
  assert.deepEqual(reads.started, ["project", "section"]);

  source = null; section = null;
  const refused = await loaded.POST(body);
  assert.equal(refused.status, 404);
  const refusedBody = await refused.json();
  assert.match(refusedBody.message, /Source board unavailable/);
});
