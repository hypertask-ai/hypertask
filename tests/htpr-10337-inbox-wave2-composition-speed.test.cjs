const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
const settle = () => new Promise((resolve) => setImmediate(resolve));
const json = (body, init = {}) => ({ body, status: init.status ?? 200 });
const at = new Date("2026-11-01T00:00:00.000Z");
test("inbox getAll deduplicates comment counts and overlaps all wave 2 reads", async () => {
  const events = [];
  let countIds;
  const d = { comments: deferred(), humanFacing: deferred(), agents: deferred(), users: deferred() };
  const project = { id: 15, title: "Board", name: "Board", teamId: 1, stalenessEnabled: false };
  const owner = { id: 8, displayName: "Owner", photoURL: null, email: "o@e" };
  const waiting = [42, 77].map((id, index) => ({
    id, projectId: 15, uniqueIndex: index + 1, status: "Normal", title: `Blocked ${id}`, waitingOnUserId: 985,
    waitingOnSetAt: at, waitingOnSetById: 8, createdAt: at, sectionChangedAt: at, lastCommentAt: null, project, user: owner, notifications: [],
  }));
  const notification = { id: 1, taskId: 42, type: "Comment", fromAgentId: "agent-1", fromUserId: null, directReply: false, createdAt: at,
    task: { id: 42, status: "Normal", section: "Todo", createdAt: at, updatedAt: at, sectionChangedAt: at, lastCommentAt: null, staleNudgedAt: null } };
  const prisma = {
    $queryRaw: async (query) => query.sql.includes("AS selected") ? [{ id: 1 }] : [{ taskId: 42, type: "Comment", fromAgentId: "agent-1", fromUserId: null, createdAt: at }],
    notification: {
      findMany: (args) => {
        if (args.where?.type === "Comment") { events.push("humanFacing"); return d.humanFacing.promise; }
        if (args.where?.directReply || args.where?.userId) return Promise.resolve([]);
        return Promise.resolve([notification]);
      },
      groupBy: async () => [],
    },
    task: { findMany: async () => waiting },
    taskReadState: { findMany: async () => [] },
    userSetting: { findUnique: async () => null },
    agent: { findMany: () => { events.push("agents"); return d.agents.promise; } },
    user: { findMany: () => { events.push("users"); return d.users.promise; } },
    comment: { groupBy: async () => [] },
  };
  const { default: getAll } = loadModule("src/utils/controllers/notifications/getAll.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": stubFlags({}),
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false },
    "@/utils/controllers/tasks/userCommentCounts": { userCommentCountsByTaskId: (ids) => { events.push("comments"); countIds = ids; return d.comments.promise; } },
    "@/utils/helperFunctions/helperFunctions": { getInboxTabs: (rows) => ({ count: rows.length }) },
    "@/utils/controllers/notifications/quietOwnerInbox": { markQuietAgentMentions: async (_db, _id, rows) => rows },
  });
  const pending = getAll("985", {}, "agent-1", null);
  for (let i = 0; i < 20 && events.length < 4; i += 1) await settle();
  assert.deepEqual([...events].sort(), ["agents", "comments", "humanFacing", "users"]);
  assert.deepEqual(countIds, [42, 77]);
  d.comments.resolve(new Map([[42, 3], [77, 5]]));
  d.humanFacing.resolve([]);
  d.agents.resolve([{ id: "agent-1", permissions: null, displayName: "Agent A", photoURL: null }]);
  d.users.resolve([{ id: 8, displayName: "Owner", photoURL: null, email: "o@e" }]);
  const result = await pending;
  assert.equal(result.status, 200);
  assert.deepEqual(Object.keys(result.json).sort(), ["notifications", "showImportantSplit", "splitsNoImportant", "structuredData"]);
  const blocked = result.json.notifications.filter((row) => row.waitingOnSynthetic);
  assert.deepEqual(blocked.map((row) => [row.id, row.task._count.comments]), [["-42", 3], ["-77", 5]]);
  assert.equal(result.json.structuredData.count, result.json.notifications.length);
});
function compositionWorld(rows) {
  const events = [];
  const d = { task: deferred(), active7: deferred(), active8: deferred(), agents: deferred(), users: deferred() };
  const prisma = {
    project: { findUnique: async () => ({ id: 15, title: "Board", name: "Board", ownerId: 6, stalenessEnabled: false }) },
    notification: { groupBy: async () => rows },
    task: { findMany: () => { events.push("tasks"); return d.task.promise; } },
    agent: { findMany: () => { events.push("agents"); return d.agents.promise; } },
    user: { findMany: () => { events.push("users"); return d.users.promise; } },
  };
  const { GET } = loadModule("src/lib/mcp/operations/inbox/composition/operation.ts", {
    "next/server": { NextResponse: { json } },
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler, validateMcpRouteAuth: async () => ({ user: { id: 6, email: "p@e" }, agentId: null, teamScope: null }), checkMcpRouteRateLimit: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => json({ success: false }, { status: 401 }) },
    "@/utils/controllers/notifications/inboxZero": { evaluateInboxZero: () => ({ totalToArchive: 0, totalLeft: 0, totalActive: 0 }), inboxZeroDoneNameFallback: () => false,
      loadActiveInboxZeroNotifications: (userId) => { events.push(`active:${userId}`); return userId === 7 ? d.active7.promise : d.active8.promise; }, loadDoneTitlesByProject: async () => new Map() },
  });
  return { GET, events, d };
}
test("inbox composition runs tasks, inboxZero users, agent and user lookups concurrently", async () => {
  const rows = [
    { userId: 7, type: "Mentioned", fromAgentId: "agent-1", fromUserId: null, taskId: 42, _count: { _all: 1 } },
    { userId: 8, type: "Mentioned", fromAgentId: null, fromUserId: 9, taskId: 42, _count: { _all: 1 } },
  ];
  const w = compositionWorld(rows);
  const pending = w.GET({ nextUrl: { searchParams: new URLSearchParams("project_id=15") } });
  for (let i = 0; i < 20 && w.events.length < 3; i += 1) await settle();
  assert.deepEqual([...w.events].sort(), ["active:7", "active:8", "tasks"]);
  w.d.task.resolve([{ id: 42, status: "Normal", section: "Todo", updatedAt: new Date(), createdAt: new Date(), sectionChangedAt: new Date(), comments: [], assignees: [] }]);
  w.d.active7.resolve([{ task: { projectId: 15 } }]);
  w.d.active8.resolve([]);
  for (let i = 0; i < 20 && w.events.length < 5; i += 1) await settle();
  assert.deepEqual([...w.events].slice(3).sort(), ["agents", "users"]);
  w.d.agents.resolve([{ id: "agent-1", displayName: "Agent A" }]);
  w.d.users.resolve([{ id: 7, displayName: "User 7" }, { id: 8, displayName: "User 8" }, { id: 9, displayName: "User 9" }]);
  const result = await pending;
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.deepEqual(result.body.users.map((user) => [user.userId, user.displayName, user.importantByActor]), [[7, "User 7", { "Agent A": 1 }], [8, "User 8", { "User 9": 1 }]]);
});
test("inbox composition skips agent and user lookups when ID arrays are empty", async () => {
  const w = compositionWorld([]);
  const result = await w.GET({ nextUrl: { searchParams: new URLSearchParams("project_id=15") } });
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.deepEqual(result.body.users, []);
  assert.deepEqual(w.events, []);
});
