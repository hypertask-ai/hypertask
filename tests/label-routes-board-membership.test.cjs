const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { pagesHandlerForAppRoute } = require("./helpers/app-route-pages.cjs");

const OUTSIDER = 7;
const MEMBER = 8;
const BOARD = 15;

const loadRoute = (relativePath, writes, userId) => {
  const tx = {
    $queryRaw: async (strings) => {
      const sql = strings.join("?");
      if (sql.includes('FROM "Task"')) return [{ id: 1, projectId: BOARD }];
      if (sql.includes('FROM "Label"')) return [{ projectId: BOARD }];
      return [];
    },
    label: {
      findFirst: async () => null,
      create: async ({ data }) => {
        writes.push("label.create");
        return { id: "new-label", value: data.value, projectId: data.projectId };
      },
    },
    taskLabel: {
      findMany: async () => [],
      findFirst: async () =>
        writes.includes("label.create")
          ? { id: "tl", taskId: 1, labelId: "new-label", label: { id: "new-label", value: "x" } }
          : null,
      create: async () => {
        writes.push("taskLabel.create");
        return { id: "tl", label: { id: "l", value: "x" } };
      },
      delete: async () => writes.push("taskLabel.delete"),
    },
  };
  const stubs = {
    "@/lib/prisma": {
      default: {
        ...tx,
        user: { findUnique: async () => ({ id: userId, displayName: "U" }) },
        $transaction: async (operation) => operation(tx),
      },
    },
    "@/lib/auth/agentScope": {
      withAgentScopeRequest: (_request, run) => run(),
      prepareAgentScope: async () => {},
    },
    "@/lib/auth/getSessionUser": {
      getSessionUser: async () => ({ userId, source: "better-auth" }),
    },
    "@/lib/mcp/tasks/services": {
      validateProjectMemberIds: async (projectId, userIds) => ({
        invalidIds: userIds.filter((id) => !(projectId === BOARD && id === MEMBER)),
        error: null,
      }),
    },
    "@/utils/controllers/activities/createLabelActivity": {
      default: async () => writes.push("activity"),
    },
    "@/lib/realtime/server": {
      broadcastBoardChange: async () => {},
      broadcastTaskChange: async () => {},
    },
    "@/lib/ai/labelClassifier": { scheduleBackfillAiLabel: () => {} },
    "@/lib/agentWebhooks/outbox": {
      persistAgentTaskUpdatedWebhook: async () => [],
      publishAgentWebhookDeliveries: async () => {},
    },
  };
  if (relativePath === createRoute) return pagesHandlerForAppRoute(loadModule, relativePath, stubs);
  return loadModule(relativePath, stubs, { cache: new Map() }).default;
};

const call = async (route, userId, body) => {
  const writes = [];
  const handler = loadRoute(route, writes, userId);
  const result = { statusCode: null, body: null };
  await handler(
    { method: "POST", headers: {}, body },
    {
      status(code) { result.statusCode = code; return this; },
      setHeader() {},
      json(value) { result.body = value; return this; },
    },
  );
  return { ...result, writes };
};

const createRoute = "src/app/api/labels/createLabel/route.ts";
const assignRoute = "src/pages/api/labels/assignLabel.ts";

test("createLabel refuses an outsider without ai_prompt (board only)", async () => {
  const r = await call(createRoute, OUTSIDER, { projectId: BOARD, value: "x", CreateLabelAndReturn: true });
  assert.equal(r.statusCode, 403);
  assert.deepEqual(r.writes, []);
});

test("createLabel refuses an outsider without ai_prompt (on a task)", async () => {
  const r = await call(createRoute, OUTSIDER, { projectId: BOARD, value: "x", taskId: 1 });
  assert.equal(r.statusCode, 403);
  assert.deepEqual(r.writes, []);
});

test("createLabel still works for a board member", async () => {
  const board = await call(createRoute, MEMBER, { projectId: BOARD, value: "x", CreateLabelAndReturn: true });
  assert.equal(board.statusCode, 200);
  assert.deepEqual(board.writes, ["label.create"]);
  const onTask = await call(createRoute, MEMBER, { projectId: BOARD, value: "x", taskId: 1 });
  assert.equal(onTask.statusCode, 200);
  assert.ok(onTask.writes.includes("label.create"));
});

test("assignLabel refuses an outsider on another board's task", async () => {
  const r = await call(assignRoute, OUTSIDER, { taskId: 1, labelId: "l" });
  assert.equal(r.statusCode, 403);
  assert.deepEqual(r.writes, []);
});

test("assignLabel still toggles a label for a board member", async () => {
  const r = await call(assignRoute, MEMBER, { taskId: 1, labelId: "l" });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.writes, ["taskLabel.create", "activity"]);
});
