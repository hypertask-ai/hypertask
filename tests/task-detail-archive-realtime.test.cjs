const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const { refreshTaskDetailQueryCache } = loadModule("src/lib/realtime/taskDetailRefresh.ts");

const MEMBER_USER_ID = 6;
const MEMBER_PROJECT = 15;
const TASK_ID = 5690;

function loadArchiveHandler() {
  const broadcasts = [];
  const updated = [];
  const targets = [];
  const stubs = {
    "@/lib/flags": stubFlags({}),
    "@/lib/prisma": {
      __esModule: true,
      default: {
        user: {
          findUnique: async () => ({
            displayName: "Member",
            photoURL: null,
            email: "member@example.com",
          }),
        },
        agent: {
          findFirst: async () => null,
          findUnique: async () => null,
        },
        task: {
          findUnique: async () => ({ status: "Normal" }),
        },
      },
    },
    "@/lib/auth/getSessionUser": {
      getSessionUser: async () => ({
        userId: MEMBER_USER_ID,
        source: "legacy",
        needsBridge: true,
      }),
    },
    "@/lib/auth/session": {
      SESSION_COOKIE: "ht_session",
      verifySession: () => ({ id: MEMBER_USER_ID }),
      signSession: () => "signed",
    },
    "@/lib/auth/resolveActingAgent": {
      resolveActingAgent: () => ({ ok: true, agentId: null }),
    },
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove":
      {
        __esModule: true,
        default: async () => undefined,
      },
    "@/utils/controllers/activities/createArchiveActivity": {
      __esModule: true,
      default: async () => undefined,
    },
    "@/models/model": {},
    "@/utils/controllers/tasks/duedateQueue": {
      cancelDueDateJob: async () => undefined,
    },
    "@/utils/controllers/tasks/single": {
      updateTaskSingle: async (newTask, _user, _agent, options) => {
        targets.push(options);
        updated.push(newTask);
        return {
          status: 200,
          json: { id: newTask.id, projectId: MEMBER_PROJECT },
        };
      },
    },
    "@/utils/controllers/notifications/broadcastInboxForTask": {
      broadcastInboxForTask: async () => undefined,
    },
    "@/lib/realtime/server": {
      broadcastBoardChange: (...args) => broadcasts.push(["board", ...args]),
      broadcastTaskChange: (...args) => broadcasts.push(["task", ...args]),
    },
  };

  const { handler } = { handler: load("src/pages/api/tasks/(un)archive.ts", stubs).default };
  return { handler, updated, broadcasts, targets };
}

async function callArchive(handler, { taskId, status, userId = MEMBER_USER_ID, column }) {
  const req = {
    method: "POST",
    body: { taskId, status, ...(column !== undefined ? { column } : {}) },
    cookies: { nookies_user: JSON.stringify({ id: userId, displayName: "Member" }) },
  };
  let statusCode = 0;
  let payload;
  const res = {
    setHeader() {},
    status(code) {
      statusCode = code;
      return res;
    },
    json(body) {
      payload = body;
      return res;
    },
  };
  await handler(req, res);
  return { status: statusCode, payload };
}

function loadSweepAutoArchives() {
  const broadcasts = [];
  const updated = [];
  const stubs = {
    "@/lib/prisma": {
      __esModule: true,
      default: {
        $queryRaw: async () => [{ id: TASK_ID, projectId: MEMBER_PROJECT, cutoff: new Date("2026-01-01T00:00:00Z"), autoArchiveAfterDays: 30 }],
        user: {
          findUnique: async () => ({
            id: 332,
            displayName: "HyperAI",
          }),
        },
        task: {
          updateMany: async ({ where, data }) => {
            updated.push({ newTask: { id: where.id, ...data } });
            return { count: 1 };
          },
        },
      },
    },
    "@/utils/controllers/tasks/single": {
      updateTaskSingle: async (newTask, ...rest) => {
        updated.push({ newTask, rest });
        return { status: 200 };
      },
    },
    "@/utils/controllers/activities/createArchiveActivity": {
      __esModule: true,
      default: async () => undefined,
    },
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove":
      {
        __esModule: true,
        default: async () => undefined,
      },
    "@/utils/controllers/tasks/duedateQueue": {
      cancelDueDateJob: async () => undefined,
    },
    "@/lib/realtime/server": {
      broadcastBoardChange: (...args) => broadcasts.push(["board", ...args]),
      broadcastTaskChange: (...args) => broadcasts.push(["task", ...args]),
    },
    "@/lib/configs/general.config": {
      generalConfig: { hyperAiId: 332 },
    },
    "@/models/model": {},
  };

  const mod = loadModule("src/utils/controllers/tasks/sweepAutoArchive.ts", stubs, { cache: new Map() });
  return { sweepAutoArchives: mod.sweepAutoArchives, updated, broadcasts };
}

test("refreshTaskDetailQueryCache cancels stale fetches before writing archived status", async () => {
  const calls = [];
  const archivedTask = { id: TASK_ID, status: "Archive" };
  const queryClient = {
    cancelQueries: async (opts) => {
      calls.push(["cancel", opts.queryKey]);
    },
    setQueryData: (key, data) => {
      calls.push(["set", key, data]);
    },
    invalidateQueries: async (opts) => {
      calls.push(["invalidate", opts.queryKey]);
    },
  };

  const task = await refreshTaskDetailQueryCache({
    queryClient,
    taskId: TASK_ID,
    fetchTask: async () => archivedTask,
  });

  assert.equal(task, archivedTask);
  assert.deepEqual(calls, [
    ["cancel", ["task-", TASK_ID]],
    ["set", ["task-", TASK_ID], archivedTask],
    ["cancel", ["priority", TASK_ID]],
    ["cancel", ["estimate", TASK_ID]],
    ["cancel", ["taskLabels", TASK_ID]],
    ["invalidate", ["taskLabels", TASK_ID]],
  ]);
});

test("board archive route broadcasts board and task channels after persistence", async () => {
  const { handler, updated, broadcasts } = loadArchiveHandler();
  const { status, payload } = await callArchive(handler, {
    taskId: TASK_ID,
    status: "Archive",
  });

  assert.equal(status, 200);
  assert.equal(payload.id, TASK_ID);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].status, "Archive");
  assert.deepEqual(broadcasts.map(([kind]) => kind), ["board", "task"]);
  assert.equal(broadcasts[0][1], MEMBER_PROJECT);
  assert.equal(broadcasts[1][1], TASK_ID);
  assert.equal(broadcasts[1][2].originUserId, MEMBER_USER_ID);
});

test("auto-archive sweep broadcasts task detail changes for each archived row", async () => {
  const { sweepAutoArchives, updated, broadcasts } = loadSweepAutoArchives();
  const archived = await sweepAutoArchives();

  assert.equal(archived, 1);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].newTask.id, TASK_ID);
  assert.equal(updated[0].newTask.status, "Archive");
  assert.deepEqual(
    broadcasts.filter(([kind]) => kind === "task").map(([, taskId]) => taskId),
    [TASK_ID]
  );
  assert.deepEqual(
    broadcasts.filter(([kind]) => kind === "board").map(([, projectId]) => projectId),
    [MEMBER_PROJECT]
  );
});


test("column archive entry point validates its target without changing single-ticket archive", async () => {
  const column = { projectId: MEMBER_PROJECT, sectionId: 11 };
  const allowed = loadArchiveHandler();
  assert.equal((await callArchive(allowed.handler, { taskId: TASK_ID, status: "Archive", column })).status, 200);
  assert.deepEqual(allowed.targets, [{ teamScope: undefined, expectedProjectId: MEMBER_PROJECT, expectedSectionId: 11, expectedStatus: "Normal" }]);
  const invalid = loadArchiveHandler();
  assert.equal((await callArchive(invalid.handler, { taskId: TASK_ID, status: "Archive", column: { projectId: MEMBER_PROJECT, sectionId: "11" } })).status, 400);
  assert.equal(invalid.updated.length, 0);
  const legacy = loadArchiveHandler();
  assert.equal((await callArchive(legacy.handler, { taskId: TASK_ID, status: "Archive" })).status, 200);
  assert.deepEqual(legacy.targets, [{ teamScope: undefined }]);
});
