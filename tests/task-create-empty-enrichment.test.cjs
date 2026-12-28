const { withStubs } = require("./helpers/stub-map.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { loadSharedRoute } = require("./helpers/groupb-route.cjs");
const { withNativeGet } = require("./helpers/app-route-pages.cjs");

const root = path.resolve(__dirname, "..");

function compile(relativePath) {
  return ts.transpileModule(
    fs.readFileSync(path.join(root, relativePath), "utf8"),
    {
      compilerOptions: {
        esModuleInterop: true,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
      },
    },
  ).outputText;
}

function execute(javascript, stubs) {
  stubs = withStubs({ "@/lib/planLimits": { isPlanLimitReachedError: () => false, isPlanLimitsEnabled: async () => false, assertTaskCountTransition: async () => {}, assertProjectTicketRoom: async () => {} }, "@/lib/storage/verifyTaskAttachmentLinks": { verifyTaskAttachmentLinks: async () => new Map() } }, stubs);
  stubs = withStubs({ "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html } }, stubs);
  stubs = withStubs({ "@/lib/auth/agentScope": require("./helpers/agent-board-scope.cjs").enforcedScope }, stubs);
  const originalLoad = Module._load;
  Module._load = (request, parent, isMain) =>
    stubs[request] ?? originalLoad(request, parent, isMain);
  try {
    const mod = { exports: {} };
    new Function("module", "exports", "require", javascript)(
      mod,
      mod.exports,
      (request) => stubs[request] ?? require(request),
    );
    return mod.exports;
  } finally {
    Module._load = originalLoad;
  }
}

function responseHarness() {
  let status = 200;
  let body;
  const headers = {};
  return {
    response: {
      setHeader: (name, value) => {
        headers[name.toLowerCase()] = value;
      },
      status: (nextStatus) => {
        status = nextStatus;
        return {
          json: (nextBody) => {
            body = nextBody;
            return nextBody;
          },
        };
      },
    },
    result: () => ({ status, body, headers }),
  };
}

function loadCreateRoute() {
  const calls = { relations: 0, urls: 0 };
  const createdTaskData = [];
  const sectionLookupCalls = [];
  const background = [];
  const task = {
    id: 41,
    title: "Fast create",
    description: "",
    description_: { id: 51, taskId: 41, content: "" },
    section: "Backlog",
    sectionId: 9,
    projectId: 15,
    project: { id: 15, teamId: null },
    parentTask: null,
    parentTaskId: null,
    userId: 6,
    uniqueIndex: 41,
    ticketNumber: "HTPR-41",
    ranking: "rank",
    status: "Normal",
    dueDate: null,
  };
  const tx = {
    project: { findUnique: async () => ({ uniqueIdentifier: "TEST" }) },
    $executeRaw: async () => undefined,
    section: {
      findFirst: async ({ where }) => {
        sectionLookupCalls.push(where);
        if (where.section_title && where.section_title !== "Backlog") return null;
        if (where.id && where.id !== 9) return null;
        return { id: 9, section_title: "Backlog" };
      },
    },
    task: {
      create: async ({ data }) => {
        createdTaskData.push(data);
        return task;
      },
    },
    priority: { create: async () => undefined },
    taskLabel: {
      createMany: async () => undefined,
      findMany: async () => [],
    },
  };
  const prisma = {
    user: {
      findUnique: async () => ({
        id: 6,
        displayName: "Valentin",
        photoURL: null,
        email: "v@example.test",
      }),
    },
    project: { findFirst: async () => ({ id: 15, section: [{ id: 9, section_title: "Backlog" }] }) },
    task: { findFirst: async () => ({ ranking: "rank" }) },
    section: {
      findUnique: async () => ({ section_title: "Backlog" }),
      findFirst: async ({ where }) =>
        where.section_title && where.section_title !== "Backlog"
          ? null
          : { id: 9, section_title: "Backlog" },
    },
    agent: { findFirst: async () => null },
    team_Activity: { update: async () => undefined },
    drafts: { createMany: async () => undefined },
  };
  const sharedRoute = loadSharedRoute(async () => ({ userId: 6 }));
  const stubs = {
    "@/utils/controllers/tasks/parentTaskAccess": execute(compile("src/utils/controllers/tasks/parentTaskAccess.ts"), {}),
    "@/lib/auth/desktopCliTokenUser": { getDesktopCliTokenUser: async () => null, logDesktopCliAuthorization() {} },
    "@/lib/api/task-writes/route": sharedRoute,
    "./route": sharedRoute,
    "@/lib/ai/composeTaskTarget": execute(compile("src/lib/ai/composeTaskTarget.ts"), {}),
    "@prisma/client": {
      Prisma: { PrismaClientKnownRequestError: class extends Error {} },
    },
    "@vercel/functions": {
      waitUntil: (promise) => background.push(promise),
    },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/utils/generateRank": { __esModule: true, default: () => "rank" },
    "@/utils/controllers/tasks/getNextUniqueTaskIndex": {
      getNextUniqueTaskIndex: async () => 41,
    },
    "@/lib/mcp/webhooks/taskEvents": {
      createTaskWithBoardWebhookOutbox: async (_db, _actor, createTask) => {
        const created = await createTask(tx);
        return {
          result: created.result,
          boardWebhookDeliveryIds: [],
        };
      },
    },
    "@/lib/mcp/webhooks/outbox": {
      publishBoardWebhookDeliveries: async () => undefined,
    },
    "@/lib/telemetry/savedWork": {
      CREATION_CHANNEL_HEADER: "X-Hypertask-Creation-Channel",
      CREATION_AGENT_HEADER: "X-Hypertask-Creation-Agent",
      creationChannelFromHeader: () => "web",
    },
    "@/lib/agentWebhooks/outbox": {
      persistAgentRunTriggerWebhooks: async () => [],
      persistAgentWebhookEvent: async () => null,
      persistAgentTaskCreatedPending: async () => undefined,
      markAgentTaskCreatedReady: async () => undefined,
      emitAgentTaskCreatedWebhook: async () => undefined,
      ensurePendingAgentTaskCreatedWebhook: async () => undefined,
    },
    "@/utils/controllers/activities/createAssignedActivity": {
      assignmentActivityUserSelect: {},
    },
    "@/lib/auth/getSessionUser": {
      getSessionUser: async () => ({ userId: 6 }),
    },
    "@/lib/flags": {
      HTPR_6929_COMPOSE_TASK_WRITER_FLAG: "htpr-6929-compose-task-writer",
      isFeatureEnabled: async () => { throw new Error("Legacy create must not read the Compose flag"); },
    },
    "@/lib/ai/taskWriterDueDate": { taskWriterDueDateForSave: () => undefined },
    "@/lib/auth/session": {
      SESSION_COOKIE: "ht_session",
      verifySession: () => null,
    },
    "@/lib/auth/resolveActingAgent": {
      resolveActingAgent: ({ bodyAgentId }) => {
        if (bodyAgentId === undefined || bodyAgentId === null) {
          return { ok: true, agentId: null };
        }
        return {
          ok: false,
          status: 403,
          message: "Agent id must match an authenticated agent session claim",
        };
      },
    },
    "@/utils/controllers/projects/getAllIncludes": {
      taskWriteAccessWhere: () => ({}),
    },
    "@/utils/controllers/projects/archivedBoardTickets": {
      assertBoardTakesNewTickets: async () => undefined,
      archivedBoardTicketRefusal: async () => null,
    },
    "@/utils/controllers/tasks/addRelatedTasks": {
      addRelatedTasks: async () => {
        calls.relations += 1;
        return { status: 200, json: [] };
      },
    },
    "@/utils/controllers/urls/addIntoTaskDesc": {
      __esModule: true,
      default: async () => {
        calls.urls += 1;
      },
    },
    "@/utils/controllers/assignees/autoAssignForSection": {
      autoAssignForSection: async () => "ready",
    },
    "@/lib/agentWebhooks/taskCreatedRecovery": {
      recoverPendingAgentTaskCreatedWebhook: async () => "recovered",
    },
    "@/utils/controllers/turbopuffer/turbopufferHelper": {
      upsertTaskToTurbopuffer: async () => undefined,
    },
    "../queues/FAST/generateSummary": {
      __esModule: true,
      default: async () => undefined,
    },
    "@/lib/ai/labelClassifier": {
      classifyNewTaskAiLabels: async () => undefined,
    },
    "@/lib/realtime/server": {
      broadcastBoardChange: async () => undefined,
    },
  };

  stubs["@/pages/api/queues/FAST/generateSummary"] = stubs["../queues/FAST/generateSummary"];
  stubs["./create-global-effects"] = execute(
    compile("src/lib/api/task-writes/create-global-effects.ts"), stubs,
  );
  stubs["@/lib/api/task-writes/create-global"] = execute(
    compile("src/lib/api/task-writes/create-global.ts"), stubs,
  );

  let createHandler;
  stubs["@/lib/api/task-writes/read-query"] = execute(compile("src/lib/api/task-writes/read-query.ts"), {});
  stubs["@/lib/api/task-writes/appRoute"] = {
    appTaskWriteHandlers: (routes) => {
      createHandler = sharedRoute.taskWriteHandler(routes);
      return {};
    },
  };
  const route = execute(compile("src/app/api/tasks/createGlobally/route.ts"), stubs);

  return {
    handler: withNativeGet(createHandler, route),
    calls,
    background,
    createdTaskData,
    sectionLookupCalls,
  };
}

const taskCreateBody = (overrides = {}) => ({
  title: "Fast create",
  userId: 6,
  projectId: 15,
  projectIdentifier: "HTPR",
  ranking: "rank",
  section_title: "Backlog",
  sectionId: 9,
  tags: [],
  assignees: [],
  relationsToAdd: [],
  urlsToAdd: [],
  description: "",
  ...overrides,
});

async function createTask(handler, body, response) {
  await handler(
    {
      method: "POST",
      headers: {},
      cookies: {},
      body,
    },
    response.response,
  );
}

function loadNotificationRoute() {
  const sharedRoute = loadSharedRoute(async () => ({ userId: 6 }));
  const allRead = execute(
    compile("src/lib/api/notification-writes/all-read.ts"),
    {
      "@/lib/api/task-writes/route": sharedRoute,
      "./response": execute(compile("src/lib/api/notification-writes/response.ts"), {}),
      "@/utils/controllers/notifications/getAllWithDecisions": {
        __esModule: true,
        default: async () => ({ status: 200, json: [] }),
      },
      "@/lib/auth/getSessionUser": {
        getSessionUser: async () => ({ userId: 6 }),
      },
    },
  );
  return sharedRoute.taskWriteHandler({ GET: async () => allRead.GET });
}

test("latency probe GET routes report handler timing", async () => {
  const createResponse = responseHarness();
  await loadCreateRoute().handler(
    {
      method: "GET",
      headers: {},
      query: { projectId: "15", position: "bottom" },
    },
    createResponse.response,
  );
  assert.equal(createResponse.result().status, 200);
  assert.match(
    createResponse.result().headers["server-timing"],
    /^total;dur=\d+\.\d$/,
  );

  const inboxResponse = responseHarness();
  await loadNotificationRoute()(
    { method: "GET", headers: {} },
    inboxResponse.response,
  );
  assert.equal(inboxResponse.result().status, 200);
  assert.match(
    inboxResponse.result().headers["server-timing"],
    /^total;dur=\d+\.\d$/,
  );
});

test("plain task creation skips empty relation and URL enrichment", async () => {
  const { handler, calls, background } = loadCreateRoute();
  const response = responseHarness();

  await createTask(handler, taskCreateBody(), response);
  await Promise.all(background);

  const result = response.result();
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.match(
    result.headers["server-timing"],
    /^validate;dur=\d+\.\d, task-create;dur=\d+\.\d, enrich;dur=\d+\.\d, total;dur=\d+\.\d$/,
  );
  assert.deepEqual(calls, { relations: 0, urls: 0 });
  assert.deepEqual(result.body.newTask.relatedTasks, {
    status: 200,
    json: [],
  });
});

test("task creation still persists requested relations and URLs", async () => {
  const { handler, calls, background } = loadCreateRoute();
  const response = responseHarness();

  await createTask(
    handler,
    taskCreateBody({
      relationsToAdd: [{ projectId: "15", uniqueIndex: "40" }],
      urlsToAdd: [{ urlString: "https://example.test" }],
    }),
    response,
  );
  await Promise.all(background);

  assert.equal(response.result().status, 200);
  assert.deepEqual(calls, { relations: 1, urls: 1 });
});

test("section fallback stays board-scoped and persists start dates", async () => {
  const { handler, background, createdTaskData, sectionLookupCalls } = loadCreateRoute();
  const response = responseHarness();
  const startDate = new Date("2026-09-05T00:00:00.000Z");

  await createTask(
    handler,
    taskCreateBody({ sectionId: undefined, section_title: undefined, startDate }),
    response,
  );
  await Promise.all(background);

  assert.equal(response.result().status, 200);
  assert.deepEqual(sectionLookupCalls, [
    { projectId: 15, visibility: true, deleted: false },
  ]);
  assert.equal(createdTaskData[0].section, "Backlog");
  assert.equal(createdTaskData[0].sectionId, 9);
  assert.equal(createdTaskData[0].startDate, startDate);
});

test("section fallback rejects a foreign section title", async () => {
  const { handler, background, createdTaskData, sectionLookupCalls } = loadCreateRoute();
  const response = responseHarness();

  await createTask(
    handler,
    taskCreateBody({ sectionId: undefined, section_title: "Foreign" }),
    response,
  );
  await Promise.all(background);

  assert.equal(response.result().status, 400);
  assert.deepEqual(sectionLookupCalls, [
    {
      projectId: 15,
      visibility: true,
      deleted: false,
      section_title: "Foreign",
    },
  ]);
  assert.match(response.result().body.message, /does not belong/);
  assert.equal(createdTaskData.length, 0);
});

test("malformed section IDs are rejected before section lookup", async () => {
  const { handler, createdTaskData, sectionLookupCalls } = loadCreateRoute();
  const response = responseHarness();

  await createTask(handler, taskCreateBody({ sectionId: true }), response);

  assert.equal(response.result().status, 400);
  assert.match(response.result().body.message, /Invalid section/);
  assert.equal(sectionLookupCalls.length, 0);
  assert.equal(createdTaskData.length, 0);
});

test("malformed start dates are rejected before task creation", async () => {
  const { handler, createdTaskData, sectionLookupCalls } = loadCreateRoute();
  const response = responseHarness();

  for (const startDate of ["not-a-date", "2026-02-30"]) {
    await createTask(handler, taskCreateBody({ startDate }), response);

    assert.equal(response.result().status, 400);
    assert.match(response.result().body.message, /Invalid start date/);
  }
  assert.equal(sectionLookupCalls.length, 0);
  assert.equal(createdTaskData.length, 0);
});
