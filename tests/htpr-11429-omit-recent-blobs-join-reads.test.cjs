const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { load } = require("./task-route-loader.cjs");

function recentTasksHarness() {
  const queries = [];
  const task = {
    id: 1,
    title: "Legacy task",
    description: "Fallback preview",
    updatedAt: new Date(),
    dueDate: new Date(),
  };
  const getRecentTasks = loadModule("src/utils/controllers/tasks/recentTasks.ts", {
    "@/lib/prisma": {
      default: { task: { findMany: async (args) => { queries.push(args); return [task]; } } },
    },
    "@/lib/agents/publicAgent": { publicAgentSelect: { id: true } },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "../projects/getAllMinimal": {
      default: async () => ({ status: 200, json: [{ id: 11, title: "Board" }] }),
    },
  }).default;
  return { getRecentTasks, queries };
}

for (const { mode, queryCount, tab } of [
  { mode: "All", queryCount: 1, tab: "All" },
  { mode: "DueDate", queryCount: 2, tab: "My Due Dates" },
  { mode: "Calendar", queryCount: 1, tab: "All" },
]) {
  test(`getRecentTasks ${mode} skips descriptionJson and keeps the description preview fallback`, async () => {
    const { getRecentTasks, queries } = recentTasksHarness();

    const result = await getRecentTasks(7, mode);

    assert.equal(queries.length, queryCount);
    for (const query of queries) {
      assert.deepEqual(query.omit, { descriptionJson: true });
      assert.equal(query.relationLoadStrategy, "join");
    }
    assert.equal(result.All[tab][0].description, "Fallback preview");
  });
}

for (const query of [{ cursor: "9" }, { q: "hello" }]) {
  test(`archived inbox ${Object.keys(query)[0]} read joins relations`, async () => {
    const queries = [];
    const rows = [{ id: 5 }];
    const { GET } = load("src/lib/api/notification-writes/archived-read.ts", {
      "@/lib/auth/agentScope": {
        withAgentScopeRequest: (_request, run) => run(),
        prepareAgentScope: async () => {},
      },
      "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
      "@/lib/prisma": {
        default: {
          $queryRaw: async () => assert.fail("cursor and search reads use findMany"),
          notification: { findMany: async (args) => { queries.push(args); return rows; } },
        },
      },
      "@/utils/controllers/notifications/getAll": { notificationInboxInclude: () => ({}) },
    });

    const response = await GET({
      headers: new Headers(),
      method: "GET",
      url: "https://app.hypertask.ai/api/notifications/getAllInbox",
      query,
      json: async () => query,
    }, { userId: 17, source: "legacy", needsBridge: true });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), rows);
    assert.equal(queries.length, 1);
    assert.equal(queries[0].relationLoadStrategy, "join");
    assert.deepEqual(queries[0].distinct, ["type", "taskId"]);
  });
}

test("labels by project joins relations and keeps task counts", async () => {
  const queries = [];
  const handler = load("src/pages/api/labels/getByProject.ts", {
    "@/lib/prisma": {
      default: {
        project: { findFirst: async () => ({ id: 15 }) },
        label: {
          findMany: async (args) => {
            queries.push(args);
            return [{ id: "bug", task: [{ task: { status: "Normal" } }, { task: { status: "Archive" } }] }];
          },
        },
      },
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 42 }) },
    "@/lib/agents/publicAgent": {},
    "@/lib/cycles": {},
    "@/lib/agents/visibility": {},
    "@/utils/controllers/notifications/visibleInboxScope": {},
  }).default;
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };

  await handler({ method: "GET", query: { projectId: "15" }, headers: {} }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
  assert.deepEqual(response.body[0]._count, { task: 1, archived: 1 });
});
