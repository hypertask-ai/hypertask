const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");

function compile(relativePath) {
  return ts.transpileModule(
    fs.readFileSync(path.join(root, relativePath), "utf8"),
    { compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } },
  ).outputText;
}

function execute(javascript, stubs) {
  const localRequire = (request) =>
    Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : require(request);
  const mod = { exports: {} };
  new Function("module", "exports", "require", javascript)(mod, mod.exports, localRequire);
  return mod.exports;
}

function gate(expected) {
  let count = 0;
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  return () => {
    if (++count >= expected) release();
    return Promise.race([ready, new Promise((_, reject) =>
      setTimeout(() => reject(new Error("enrichers ran sequentially")), 200))]);
  };
}

test("notification creation joins relation loads on both reminder paths", async () => {
  const createCalls = [];
  const prisma = {};
  const mod = execute(
    compile("src/utils/controllers/notifications/creation-service/check-reminder_create-notification.ts"),
    {
      "@/lib/prisma": { __esModule: true, default: prisma },
      "@/utils/controllers/reminders/invokeReminder": { __esModule: true, default: async () => undefined },
      "../get-userSettings-preference": { getUserPreferenceFromUserId: async () => ({}) },
      "@/lib/realtime/server": { broadcastInboxChange: async () => undefined },
      "@/lib/taskCardActions/writeLocks": { withTaskInboxWriteLock: async (_taskId, fn) => fn({}) },
      "../projectMute": { filterProjectMutedUserIds: async (ids) => ids, isProjectMuted: async () => false },
    },
  );
  const database = (reminder) => ({
    reminder: { findFirst: async () => reminder },
    notification: {
      create: async (args) => {
        createCalls.push(args);
        return args.data;
      },
    },
  });
  await mod.default(6, 15, 41, { userId: 6 }, false, database({ invokeCondition: "Other" }));
  await mod.default(6, 15, 41, { userId: 6 }, false, database(null));
  assert.equal(createCalls.length, 2);
  for (const call of createCalls) assert.equal(call.relationLoadStrategy, "join");
});

test("team membership joins user on insert and promote paths", async () => {
  const { ensureTeamMembership } = execute(compile("src/lib/teamMembership.ts"), {
    "@/lib/prisma": { __esModule: true, default: { member_Team: {} } },
  });
  const findCalls = [];
  const storeFor = (insertedCount) => ({
    createMany: async () => ({ count: insertedCount }),
    updateMany: async () => ({ count: 1 }),
    findUnique: async (args) => {
      findCalls.push(args);
      return { id: 1, user: { id: 6 } };
    },
  });
  const input = { googleAccountId: "g", teamId: "team-1", userId: 6 };
  assert.equal((await ensureTeamMembership(input, storeFor(1))).created, true);
  assert.equal((await ensureTeamMembership(input, storeFor(0))).created, true);
  assert.equal(findCalls.length, 2);
  for (const call of findCalls) assert.equal(call.relationLoadStrategy, "join");
});

test("global create joins relation loads and overlaps post-create enrichers", async () => {
  const txCalls = { task: [], priority: [], taskLabel: [] };
  const phase1 = gate(2);
  const phase2 = gate(3);
  const task = {
    id: 41, title: "Fast create", description: "", section: "Backlog", sectionId: 9,
    projectId: 15, project: { id: 15, teamId: null }, parentTask: null, parentTaskId: null,
    userId: 6, uniqueIndex: 41, ticketNumber: "HTPR-41", ranking: "rank", status: "Normal",
    dueDate: "2026-09-05T00:00:00.000Z", startDate: null,
    description_: { id: 51, taskId: 41, content: "" },
  };
  const tx = {
    $executeRaw: async () => undefined,
    project: { findUnique: async () => ({ uniqueIdentifier: "TEST", firstTaskPointerTaskId: null }) },
    section: { findFirst: async () => ({ id: 9, section_title: "Backlog" }) },
    task: {
      findFirst: async () => ({ ranking: "rank" }),
      create: async (args) => { txCalls.task.push(args); return task; },
    },
    priority: { create: async (args) => {
      txCalls.priority.push(args);
      return { id: 7, priority_index: 0, Priority_Value: "High" };
    } },
    taskLabel: {
      createMany: async () => undefined,
      findMany: async (args) => { txCalls.taskLabel.push(args); return []; },
    },
  };
  const prisma = {
    user: { findUnique: async () => ({ id: 6, displayName: "Valentin", photoURL: null, email: "v@example.test" }) },
    project: { findFirst: async () => ({ id: 15, status: "Normal" }) },
    label: { findMany: async () => [{ id: "label-1" }] },
  };
  const stubs = {
    "@/lib/storage/verifyTaskAttachmentLinks": { verifyTaskAttachmentLinks: async () => new Map() },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, isPlanLimitsEnabled: async () => false, planLimitResponse: () => ({ status: 400, body: {} }) },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html },
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => undefined },
    "@/utils/controllers/tasks/parentTaskAccess": { assertParentTaskOnBoard: async () => undefined, ParentTaskNotFoundError: class extends Error {} },
    "@/lib/ai/taskWriterDueDate": { taskWriterDueDateForSave: () => undefined },
    "next/server": { NextResponse: { json: (body, init) => ({ body, status: init?.status ?? 200, headers: init?.headers }) } },
    zod: { z: { custom: () => ({ safeParse: (value) => ({ success: true, data: value }) }) } },
    "better-auth/cookies": { parseCookies: () => new Map() },
    "@prisma/client": { Prisma: { PrismaClientKnownRequestError: class extends Error {} } },
    "@/lib/ai/composeTaskTarget": { isEmptyComposeTarget: () => false },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/utils/controllers/logs/quietPersonalLog": { logPersonal: async (_userId, label) => (label === "task description" ? phase2() : undefined) },
    "@/utils/controllers/tasks/getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 41 },
    "@/utils/generateRank": { __esModule: true, default: () => "rank" },
    "@/lib/mcp/webhooks/taskEvents": { createTaskWithBoardWebhookOutbox: async (_db, _actor, createTask) => ({
      result: (await createTask(tx)).result, boardWebhookDeliveryIds: ["delivery-1"],
    }) },
    "@/lib/mcp/webhooks/outbox": { publishBoardWebhookDeliveries: async () => phase2() },
    "@/lib/mcp/tasks/services": { validateProjectMemberIds: async () => ({ invalidIds: [] }) },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => true },
    "@/pages/api/queues/duedateQueue": { scheduleDueDateJob: async () => undefined },
    "@/lib/agentWebhooks/outbox": { persistAgentTaskCreatedPending: async () => undefined },
    "@/lib/telemetry/savedWork": { CREATION_AGENT_HEADER: "X-Hypertask-Creation-Agent", CREATION_CHANNEL_HEADER: "X-Hypertask-Creation-Channel", creationChannelFromHeader: () => "web" },
    "@/lib/auth/resolveActingAgent": { resolveActingAgent: () => ({ ok: true, agentId: null }) },
    "@/lib/auth/session": { SESSION_COOKIE: "ht_session", verifySession: () => null },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/projects/archivedBoardTickets": { archivedBoardTicketRefusal: async () => null },
    "./create-global-effects": {
      schedulePostCreateWork: () => undefined,
      persistAssignee: async (_tx, _user, _taskId, assignee) => assignee,
      createAssigneeActivityAndNotification: async () => phase2(),
      createPriorityActivity: async () => phase1(),
      createEstimateAndActivity: async () => { await phase1(); return { estimate: { id: 9 } }; },
      getActiveAgentOwnerId: async () => 6,
      isAgentAssignee: (assignee) => typeof assignee.id === "string",
    },
    "./route": { taskWriteRoute: (options) => async (request, session) => options.operation(request.body, session, request) },
  };
  const { POST } = execute(compile("src/lib/api/task-writes/create-global.ts"), stubs);
  const body = {
    title: "Fast create", userId: 6, projectId: 15, ranking: "rank", sectionId: 9,
    tags: [{ id: "label-1" }], assignees: [{ id: 6 }], relationsToAdd: [], urlsToAdd: [],
    priority: { priority_index: 0, Priority_Value: "High" },
    estimate: { estimate_index: 1, estimate_value: "M" },
    dueDate: "2026-09-05T00:00:00.000Z", description: "",
  };
  const request = { body, method: "POST", headers: new Headers(), cookies: {}, json: async () => body };
  const response = await POST(request, { userId: 6 });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(txCalls.task.length, 1);
  assert.equal(txCalls.task[0].relationLoadStrategy, "join");
  assert.equal(txCalls.priority.length, 1);
  assert.equal(txCalls.priority[0].relationLoadStrategy, "join");
  assert.equal(txCalls.taskLabel.length, 1);
  assert.equal(txCalls.taskLabel[0].relationLoadStrategy, "join");
});
