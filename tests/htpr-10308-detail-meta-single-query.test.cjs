const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const followers = [
  { id: 1, taskId: 7, userId: 10, agentId: null, mentionById: null, mentionAt: null, user: { id: 10, displayName: "Creator", photoURL: null }, agent: null },
  { id: 2, taskId: 7, userId: 11, agentId: null, mentionById: null, mentionAt: null, user: { id: 11, displayName: "Other", photoURL: null }, agent: null },
  { id: 3, taskId: 7, userId: null, agentId: "agent-1", mentionById: null, mentionAt: null, user: null, agent: { id: "agent-1", displayName: "Agent", photoURL: null } },
];

function setup(task) {
  const queries = [];
  const satellite = [];
  const prisma = {
    task: { findFirst: async (query) => { queries.push(query); return task; } },
    priority: { findFirst: async (query) => { satellite.push(["priority", query]); return null; } },
    estimate: { findFirst: async (query) => { satellite.push(["estimate", query]); return null; } },
    taskLabel: { findMany: async (query) => { satellite.push(["taskLabel", query]); return []; } },
    follower: { findMany: async (query) => { satellite.push(["follower", query]); return []; } },
  };
  const loaded = loadModule("src/lib/api/task-writes/detail-meta-read.ts", {
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 10 }) },
    "@/lib/auth/session": { SESSION_COOKIE: "session", verifySession: () => null },
    "better-auth/cookies": { parseCookies: () => new Map() },
  });
  return { GET: loaded.GET, queries, satellite };
}

async function invoke(GET, query, session = { userId: 10 }) {
  const params = new URLSearchParams(query);
  const response = await GET({
    url: `https://example.test/api/tasks/detailMeta?${params}`,
    headers: new Headers(),
    method: "GET",
  }, session);
  return { status: response.status, body: await response.json(), cacheControl: response.headers.get("cache-control"), vary: response.headers.get("vary") };
}

test("authorized detailMeta reads metadata in one task query and filters the human creator", async () => {
  const priority = { id: 21, priority: "High" };
  const estimate = { id: 22, estimate: 5 };
  const taskLabels = [{ id: 23, taskId: 7, labelId: 24, label: { id: 24, value: "Bug" } }];
  const { GET, queries, satellite } = setup({ userId: 10, agentId: null, priority, estimate, taskLabels, followers });
  const result = await invoke(GET, { taskId: "7" });
  assert.equal(result.status, 200);
  assert.equal(result.cacheControl, "private, no-store");
  assert.equal(result.vary, "Cookie");
  assert.deepEqual(result.body, { priority, estimate, labels: taskLabels, followers: [followers[1], followers[2]] });
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].where, { id: 7, project: { ownerId: 10 } });
  assert.deepEqual(Object.keys(queries[0].select).sort(), ["agentId", "estimate", "followers", "priority", "taskLabels", "userId"]);
  assert.deepEqual(satellite, []);
});

test("agent creator is filtered from followers", async () => {
  const { GET, queries, satellite } = setup({ userId: 10, agentId: "agent-1", priority: null, estimate: null, taskLabels: [], followers });
  const result = await invoke(GET, { taskId: "7" });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.followers.map((row) => row.id), [1, 2]);
  assert.equal(queries.length, 1);
  assert.deepEqual(satellite, []);
});

test("denied or missing task returns 404 without satellite reads", async () => {
  const { GET, queries, satellite } = setup(null);
  const result = await invoke(GET, { taskId: "7" }, { userId: 9 });
  assert.equal(result.status, 404);
  assert.deepEqual(result.body, { message: "Task not found" });
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].where, { id: 7, project: { ownerId: 9 } });
  assert.deepEqual(satellite, []);
});

test("missing or invalid taskId returns 400 before any query", async () => {
  const { GET, queries, satellite } = setup(null);
  const missing = await invoke(GET, {});
  assert.equal(missing.status, 400);
  assert.deepEqual(missing.body, { message: "Missing Required Task ID" });
  const invalid = await invoke(GET, { taskId: "abc" });
  assert.equal(invalid.status, 400);
  assert.deepEqual(invalid.body, { message: "Invalid Task ID" });
  assert.deepEqual(queries, []);
  assert.deepEqual(satellite, []);
});
