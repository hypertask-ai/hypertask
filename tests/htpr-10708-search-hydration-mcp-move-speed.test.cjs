const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const settle = () => new Promise((done) => setImmediate(done));
const lazy = (onStart, run) => ({
  then(resolve, reject) {
    onStart();
    return run().then(resolve, reject);
  },
});
const passthroughScope = { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} };

function searchValues({ rawRows, assignees }) {
  const started = [];
  const handler = loadModule("src/pages/api/search/values.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/auth/agentScope": passthroughScope,
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({ ownerId: 6 }) },
    "@/lib/prisma": { default: {
      project: { findMany: async () => [{ id: 7, title: "Visible" }] },
      $queryRaw: () => { started.push("raw"); return rawRows; },
      assignees: { findMany: () => lazy(() => started.push("assignees"), assignees) },
      task: { findMany: async () => [] },
      user: { findMany: async () => {
        started.push("user");
        return [
          { id: 2, displayName: "Alina", email: "alina@test", members: [], tasks: [], assignees: [] },
          { id: 1, displayName: "Alice", email: "alice@test", members: [{ projectId: 7 }], tasks: [], assignees: [] },
        ];
      } },
    } },
  }).default;
  const result = {};
  const res = {
    status(code) { result.status = code; return res; },
    json(body) { result.body = body; return res; },
  };
  const request = { method: "GET", headers: {}, query: { operator: "from", value: "al", boardId: "7" } };
  return { started, result, run: () => handler(request, res) };
}

test("search values overlaps recent assignees with the eligible user scan", async () => {
  const raw = deferred();
  const search = searchValues({ rawRows: raw.promise, assignees: async () => [{ userId: 1 }] });
  const pending = search.run();
  await settle();
  assert.deepEqual([...search.started].sort(), ["assignees", "raw"]);
  raw.resolve([{ id: 1 }, { id: 2 }]);
  await pending;
  assert.equal(search.result.status, 200);
  assert.deepEqual(search.result.body, { candidates: [
    { id: 1, name: "Alice", email: "alice@test" },
    { id: 2, name: "Alina", email: "alina@test" },
  ] });
});

test("search values returns empty without leaking a failed assignee read", async () => {
  const unhandled = [];
  const listener = (error) => unhandled.push(error);
  process.on("unhandledRejection", listener);
  try {
    const raw = deferred();
    const search = searchValues({ rawRows: raw.promise, assignees: async () => { throw new Error("assignees unavailable"); } });
    const pending = search.run();
    await settle();
    await settle();
    assert.ok(search.started.includes("assignees"));
    raw.resolve([]);
    await pending;
    await settle();
    assert.equal(search.result.status, 200);
    assert.deepEqual(search.result.body, { candidates: [] });
    assert.equal(search.started.includes("user"), false);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", listener);
  }
});

test("ticket group hydration joins relations and keeps requested order", async () => {
  const queries = [];
  const row = (id) => ({ id, title: `Ticket ${id}`, ticketNumber: null, uniqueIndex: id + 10, projectId: 15, section: "Todo", priority: null, assignees: [] });
  const { hydrateTicketGroups } = loadModule("src/lib/ai/chatStream/ticketGroups.ts", {
    "@/lib/prisma": { default: { task: { findMany: async (args) => { queries.push(args); return [row(1), row(2)]; } } } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({ ownerId: 6 }) },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "@/lib/auth/agentScope": passthroughScope,
  });
  const groups = await hydrateTicketGroups([{ label: "Next", taskIds: [2, 1] }, { taskIds: [9] }], 6);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
  assert.deepEqual(queries[0].where.id, { in: [2, 1, 9] });
  assert.deepEqual(groups, [{ label: "Next", tasks: [2, 1].map((id) => ({
    ...row(id), ticketNumber: undefined, url: `/detail/project-15/${id + 10}`,
  })) }]);
});

test("task notifications load all recipient devices once alongside the spam check", async () => {
  const spam = deferred();
  const started = [];
  const queries = [];
  const pushes = [];
  const device = (id, userId) => ({ id, userId, user: { id: userId } });
  const { default: dispatch } = loadModule("src/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove.ts", {
    "@/lib/prisma": { default: {
      task: { findUnique: async () => ({ id: 99, projectId: 15, userId: 1, title: "Fixture", status: "Archive", uniqueIndex: 4 }) },
      notification: { findMany: () => { started.push("spam"); return spam.promise; } },
      comment: { findMany: async () => [] },
      subscribedDevices: { findMany: (args) => {
        queries.push(args);
        return lazy(() => started.push("devices"), async () => [device("a", 1), device("b", 2), device("c", 1)]);
      } },
    } },
    "../IdsToSendNotificationsTo": { default: async () => [1, 2, 3] },
    "./check-reminder_create-notification": { default: async (userId) => ({ userId, fromUser: { displayName: "Actor" } }) },
    "../../FCM": { sendDataNewCommentFCM: (body) => pushes.push(body) },
  });
  const pending = dispatch(6, "TaskArchived", 99, 15);
  await settle();
  assert.deepEqual([...started].sort(), ["devices", "spam"]);
  assert.deepEqual(pushes, []);
  spam.resolve([]);
  assert.equal(await pending, true);
  assert.deepEqual(queries, [{ relationLoadStrategy: "join", where: { userId: { in: [1, 2, 3] } }, include: { user: true } }]);
  assert.deepEqual(pushes.map(({ payload, devices }) => [payload.userId, devices.map(({ id }) => id)]), [[1, ["a", "c"]], [2, ["b"]], [3, []]]);
});

test("MCP task label queries and created ticket lookup join their relations", () => {
  const source = fs.readFileSync(path.join(root, "src/lib/mcp/tasks/services.ts"), "utf8");
  const labelQueries = source.match(/taskLabel\.(?:findMany|create)\(\{\s+[^\n]+/g);
  assert.equal(labelQueries.length, 6);
  for (const query of labelQueries) assert.match(query, /relationLoadStrategy: "join"/);
  assert.match(source, /taskWithDescription = await prisma\.task\.findUnique\(\{\s+relationLoadStrategy: "join",[\s\S]{0,250}?include: taskDetailInclude\(userId\)/);
});
