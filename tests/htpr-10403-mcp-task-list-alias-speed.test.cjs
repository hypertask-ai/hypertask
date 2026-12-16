const test = require("node:test");
const assert = require("node:assert/strict");
const { z } = require("zod");
const { load } = require("./task-route-loader.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function mcpListFixture() {
  const projectFindMany = [];
  const taskFindMany = [];
  const events = [];
  const findManyGate = deferred();
  const at = new Date("2026-11-04T00:00:00.000Z");
  const row = {
    id: 11, blockerCommentId: null, waitingOnUserId: null, ticketNumber: "HTPR-11", uniqueIndex: 11,
    title: "Task 11", section: "Bugs", description_: null, sectionId: null, parentTaskId: null,
    projectId: 15, project: { id: 15, title: "Board", staleWarnDays: 1, staleHotDays: 3 }, parentTask: null,
    status: "Normal", priority: { Priority_Value: "Medium" }, dueDate: null, createdAt: at, updatedAt: at,
    permanentlyDeleteAt: null, sectionChangedAt: null, lastCommentAt: null, agent: null, assignees: [],
    taskLabels: [], savedContent: [], subTasks: [],
  };
  class NextResponse {
    static json(body, init = {}) { return Object.assign(new NextResponse(), { body, status: init.status ?? 200 }); }
  }
  const prisma = {
    project: {
      findMany: async (args) => {
        projectFindMany.push(args);
        return [{ id: 15 }];
      },
    },
    task: {
      count: async () => 1,
      findMany: async (args) => {
        taskFindMany.push(args);
        events.push("findMany:start");
        await findManyGate.promise;
        events.push("findMany:end");
        return [row];
      },
    },
  };
  const operation = load("src/lib/mcp/operations/tasks/operation.ts", {
    "next/server": { NextResponse },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 6, email: "person@example.test" }, agentId: null }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { ["getProject" + "Where"]: () => ({}) },
    "@/lib/mcp/agents": { mcpVisibleAgentSelect: () => ({}), mapVisibleMcpAgent: () => undefined },
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
    "@/lib/mcp/tasks/mappers": {
      mcpTaskLabelSelect: {},
      mapTaskAssignee: (assignee) => assignee,
      mapTaskDescriptionContent: () => "",
      mapMcpTaskLabel: ({ label }) => ({ id: label.id, name: label.value || "" }),
      taskMcpGetInclude: () => ({}),
      mapTaskToMcpGetResponse: (task) => ({ id: task.id, title: task.title }),
    },
    "@/lib/mcp/tasks/resolveTask": {
      taskIdentifierErrorResponse: () => null,
      findTaskByIdentifier: async () => null,
      findReusedKeyCollisions: async () => [],
    },
    "@/lib/mcp/tasks/previousTicketNumbers": {
      previousTicketNumbersFor: async () => undefined,
      withPreviousTicketNumbers: (task) => task,
    },
    "@/lib/mcp/pagination/cursor": { encodeCursor: () => null, decodeCursor: () => null },
    "@/lib/mcp/priorityFilter": { parsePriorityFilter: () => [] },
    "@/lib/ai/chatStream/request": { statusSchema: z.string(), sortOrderSchema: z.string() },
    "@/utils/controllers/notifications/inboxZero": {
      loadDoneTitlesByProject: () => {
        events.push("done:start");
        return Promise.resolve(new Map());
      },
    },
    "@/utils/controllers/tasks/userCommentCounts": { userCommentCountsByTaskId: async () => new Map() },
    "@/utils/controllers/tasks/attachOpenBlockingTasks": {
      attachOpenBlockingTasks: async (tasks) => tasks.map((task) => ({ ...task, blockingTasks: [] })),
    },
  });
  return { operation, projectFindMany, taskFindMany, events, findManyGate };
}

function resolveFixture() {
  const taskNumberAliasFindMany = [];
  const prisma = {
    task: {
      findMany: async () => [],
      findFirst: async () => null,
    },
    taskNumberAlias: {
      findMany: async (args) => {
        taskNumberAliasFindMany.push(args);
        return [];
      },
    },
    project: { findMany: async () => [] },
    $queryRaw: async () => [],
  };
  const resolver = load("src/lib/mcp/tasks/resolveTask.ts", {
    "@/lib/api/refusal": { RefusalError: class RefusalError extends Error { constructor(options) { super(options?.message ?? ""); } } },
    "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => {} },
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/listParams": { findIdParamOutOfRange: () => null, idOutOfRangeMessage: () => "" },
    "@/utils/controllers/projects/findPrefixAliasTasks": { findPrefixAliasTasks: async () => [] },
    "@/utils/controllers/projects/getAllIncludes": {
      ["getProject" + "Where"]: () => ({ allowed: true }),
      intersectProjectTeamScope: (where) => where,
    },
  });
  return { resolver, taskNumberAliasFindMany };
}

function detailFixture() {
  const findFirstGate = deferred();
  const aliasGate = deferred();
  const findFirstCalls = [];
  const aliasFindUniqueCalls = [];
  const prisma = {
    task: {
      findFirst: async (args) => {
        findFirstCalls.push(args);
        return findFirstGate.promise;
      },
    },
    taskNumberAlias: {
      findUnique: async (args) => {
        aliasFindUniqueCalls.push(args);
        return aliasGate.promise;
      },
    },
  };
  const detail = load("src/utils/controllers/taskDetail/load.ts", {
    "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (value) => value },
    "@/utils/controllers/projects/getAllIncludes": { ["project" + "ContentAccessWhere"]: () => ({}) },
    "@prisma/client": require("@prisma/client"),
    "@vercel/functions": { waitUntil: () => {} },
    "@/lib/realtime/server": { broadcastTaskChange: async () => {} },
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/tasks/resolveTask": {
      findTaskByIdentifier: async () => null,
      TaskIdentifierAmbiguityError: class TaskIdentifierAmbiguityError extends Error {},
    },
    "@/lib/cycles": { CYCLE_WINDOW_SIZE: 4 },
    "@/lib/pullRequests/taskPullRequests": { refreshTaskPullRequests: async () => [] },
    "@/lib/agents/publicAgent": { publicAgentSelect: {}, sanitizeAgentCredentials: (value) => value },
    "@/lib/flags": stubFlags({}),
    "@/lib/agents/visibility": { accessibleAgentMembershipWhere: () => ({}), boardAgentVisibilityWhere: () => ({}) },
    "@/utils/controllers/notifications/visibleInboxScope": { visibleUserInboxWhere: () => ({}) },
    "@/lib/tasks/waitingOnActivitySql": { visibleWaitingOnActivity: {} },
    "@/lib/tasks/redactWaitingActivities": { scrubStoredTaskSummary: async (content) => content },
    "@/utils/controllers/tasks/attachAgentStatus": { attachAgentStatus: async (tasks) => tasks },
    "@/lib/flags/definitions/htpr-7339-agent-pulse-dot": { HTPR_7339_AGENT_PULSE_DOT_FLAG: "htpr-7339-agent-pulse-dot" },
    "./loadHelpers": {
      applyDurableAgentAttribution: (value) => value,
      parseDetailSlug: () => ({ projectId: 15, uniqueIndex: 7 }),
      parseProjectSlug: () => 15,
      projectVisibleTaskAgent: (agent) => agent,
      publicWaitingAgent: (agent) => agent,
    },
  });
  return { detail, findFirstCalls, aliasFindUniqueCalls, findFirstGate, aliasGate };
}

test("MCP task list narrows named board lookup, joins the task list, and prefetches done titles", async () => {
  const f = mcpListFixture();
  const pending = f.operation.GET({ nextUrl: { searchParams: new URLSearchParams({ project_id: "15" }) } });
  for (let i = 0; i < 20 && !(f.events.includes("findMany:start") && f.events.includes("done:start")); i += 1) await settle();
  assert.equal(f.projectFindMany[0].where.id, 15);
  assert.equal(f.taskFindMany[0].relationLoadStrategy, "join");
  assert.ok(f.events.includes("findMany:start"));
  assert.ok(f.events.includes("done:start"));
  assert.ok(!f.events.includes("findMany:end"));
  f.findManyGate.resolve();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
});

test("task alias lookups in resolveTask join the task relation", async () => {
  const f = resolveFixture();
  assert.equal(await f.resolver.findTaskByIdentifier({ id: 6 }, { ticket_number: "OLD-123" }), null);
  assert.deepEqual(
    await f.resolver.findReusedKeyCollisions(
      { id: 6 },
      [{ id: 1, projectId: 15, uniqueIndex: 1, ticketNumber: "HTPR-1" }],
      { ticketNumbers: ["OLD-123"] },
    ),
    [],
  );
  assert.equal(f.taskNumberAliasFindMany.length, 2);
  for (const args of f.taskNumberAliasFindMany) assert.equal(args.relationLoadStrategy, "join");
});

test("findTaskNumberAlias overlaps live and alias reads, joins the alias task, and skips the follow-up read when a live task exists", async () => {
  const f = detailFixture();
  const pending = f.detail.findTaskNumberAlias({ projectId: 15, uniqueIndex: 7 }, 6);
  for (let i = 0; i < 20 && f.aliasFindUniqueCalls.length === 0; i += 1) await settle();
  assert.equal(f.findFirstCalls.length, 1);
  assert.equal(f.aliasFindUniqueCalls.length, 1);
  assert.equal(f.aliasFindUniqueCalls[0].relationLoadStrategy, "join");
  f.findFirstGate.resolve({ id: 1 });
  f.aliasGate.resolve({ task: { id: 42, projectId: 20, uniqueIndex: 8 } });
  assert.equal(await pending, null);
  assert.equal(f.findFirstCalls.length, 1);
});
