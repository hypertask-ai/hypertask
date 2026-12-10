const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 6;
const PROJECT_ID = 15;
const TASK_ID = 6281;

function loadHandler(relativePath, stubs) {
  const mod = loadModule(relativePath, stubs, { cache: new Map() });
  return mod.default ?? mod;
}

function makeResponse() {
  let statusCode = 0;
  const res = {
    setHeader() {},
    status(code) {
      statusCode = code;
      return res;
    },
    json() {
      return res;
    },
  };
  res.statusCode = () => statusCode;
  return res;
}

const realtimeStubs = (broadcasts) => ({
  broadcastBoardChange: (...args) => broadcasts.push(["board", ...args]),
  broadcastTaskChange: (...args) => broadcasts.push(["task", ...args]),
});

const sessionStub = {
  "@/lib/auth/getSessionUser": {
    getSessionUser: async () => ({ userId: USER_ID, source: "legacy", needsBridge: true }),
  },
  "@/lib/auth/sessionUserRecord": {
    loadSessionUserRecord: async (id) => ({ id, displayName: "Tester" }),
  },
};

const requestHeaders = {};

test("setDueDate broadcasts task:changed to open detail views", async () => {
  const broadcasts = [];
  const stubs = {
    "date-fns": { subMinutes: (d) => d },
    "@/lib/prisma": {
      __esModule: true,
      default: { agent: { findUnique: async () => null } },
    },
    "@/utils/controllers/activities/createTaskDueDateActivity": {
      __esModule: true,
      default: async () => undefined,
    },
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove":
      { __esModule: true, default: async () => undefined },
    "@/pages/api/queues/duedateQueue": {
      cancelDueDateJob: async () => undefined,
      scheduleDueDateJob: async () => undefined,
    },
    "@/utils/controllers/tasks/single": {
      __esModule: true,
      updateTaskSingle: async () => ({
        status: 200,
        json: { id: TASK_ID, projectId: PROJECT_ID, dueDate: new Date() },
        oldTask: { dueDate: null },
      }),
    },
    "@/lib/realtime/server": { __esModule: true, ...realtimeStubs(broadcasts) },
    ...sessionStub,
  };
  const handler = load("src/pages/api/tasks/setDueDate.ts", stubs).default;
  const res = makeResponse();
  await handler(
    { method: "POST", body: { taskId: TASK_ID, dueDate: new Date() }, headers: requestHeaders },
    res
  );
  assert.equal(res.statusCode(), 200);
  assert.deepEqual(
    broadcasts.filter(([kind]) => kind === "task"),
    [["task", TASK_ID, { originUserId: USER_ID }]]
  );
  assert.ok(broadcasts.some(([kind]) => kind === "board"));
});

test("setStartDate broadcasts task:changed to open detail views", async () => {
  const broadcasts = [];
  const stubs = {
    "@/utils/controllers/tasks/single": {
      __esModule: true,
      updateTaskSingle: async () => ({
        status: 200,
        json: { id: TASK_ID, projectId: PROJECT_ID, startDate: new Date() },
      }),
    },
    "@/utils/controllers/tasks/assertTaskAccess": {
      __esModule: true,
      userCanAccessTask: async () => true,
    },
    "@/lib/realtime/server": { __esModule: true, ...realtimeStubs(broadcasts) },
    ...sessionStub,
  };
  const handler = load("src/pages/api/tasks/setStartDate.ts", stubs).default;
  const res = makeResponse();
  await handler(
    { method: "POST", body: { taskId: TASK_ID, startDate: new Date() }, headers: requestHeaders },
    res
  );
  assert.equal(res.statusCode(), 200);
  assert.deepEqual(
    broadcasts.filter(([kind]) => kind === "task"),
    [["task", TASK_ID, { originUserId: USER_ID }]]
  );
  assert.ok(broadcasts.some(([kind]) => kind === "board"));
});

test("assignLabel broadcasts task:changed to open detail views", async () => {
  const broadcasts = [];
  let queryRawCall = 0;
  const tx = {
    $queryRaw: async () => {
      queryRawCall += 1;
      return queryRawCall === 2 ? [] : [{ projectId: PROJECT_ID }];
    },
    taskLabel: {
      findFirst: async () => null,
      create: async () => ({ id: 1, label: { id: 1, value: "bug" } }),
      delete: async () => undefined,
      findMany: async () => [{ label: { id: 1, value: "bug" } }],
    },
  };
  const stubs = {
    "@/lib/prisma": {
      __esModule: true,
      default: {
        user: {
          findUnique: async () => ({ id: USER_ID, displayName: "Member" }),
        },
        $transaction: async (fn) => fn(tx),
      },
    },
    "@/utils/controllers/activities/createLabelActivity": {
      __esModule: true,
      default: async () => undefined,
    },
    "@/lib/agentWebhooks/outbox": {
      __esModule: true,
      persistAgentTaskUpdatedWebhook: async () => [],
      publishAgentWebhookDeliveries: async () => undefined,
    },
    "@/lib/realtime/server": { __esModule: true, ...realtimeStubs(broadcasts) },
    "@/lib/mcp/tasks/services": {
      __esModule: true,
      validateProjectMemberIds: async () => ({ invalidIds: [], error: null }),
    },
    ...sessionStub,
  };
  const handler = loadHandler("src/pages/api/labels/assignLabel.ts", stubs);
  const res = makeResponse();
  await handler(
    { method: "POST", body: { taskId: TASK_ID, labelId: 1 }, headers: requestHeaders },
    res
  );
  assert.equal(res.statusCode(), 200);
  assert.deepEqual(
    broadcasts.filter(([kind]) => kind === "task"),
    [["task", TASK_ID, { originUserId: USER_ID }]]
  );
  assert.ok(broadcasts.some(([kind]) => kind === "board"));
});

test("assignees/assign broadcasts task:changed to open detail views", async () => {
  const broadcasts = [];
  const stubs = {
    "@/lib/identity": require("./task-route-loader.cjs").load("src/lib/identity.ts", {}),
    "@/utils/controllers/assignees/assign": {
      __esModule: true,
      default: async () => ({ status: 200, json: { message: "Success" } }),
    },
    "@/lib/prisma": {
      __esModule: true,
      default: {
        user: { findUnique: async () => ({ id: USER_ID }) },
        task: { findFirst: async () => ({ projectId: PROJECT_ID }) },
      },
    },
    "@/lib/auth/getSessionUser": {
      __esModule: true,
      default: async () => ({ userId: USER_ID }),
      getSessionUser: async () => ({ userId: USER_ID }),
    },
    "@/utils/controllers/projects/getAllIncludes": {
      __esModule: true,
      getProjectWhere: () => ({}),
    },
    "@/lib/realtime/server": { __esModule: true, ...realtimeStubs(broadcasts) },
  };
  const handler = loadHandler("src/pages/api/assignees/assign.ts", stubs);
  const res = makeResponse();
  await handler(
    { method: "POST", body: { taskId: TASK_ID, userId: USER_ID }, headers: requestHeaders },
    res
  );
  assert.equal(res.statusCode(), 200);
  assert.deepEqual(
    broadcasts.filter(([kind]) => kind === "task"),
    [["task", TASK_ID, { originUserId: USER_ID }]]
  );
  assert.ok(broadcasts.some(([kind]) => kind === "board"));
});
