const test = require("node:test");
const assert = require("node:assert/strict");
const { z } = require("zod");
const { load } = require("./task-route-loader.cjs");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const settle = async (times = 20) => {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

const at = new Date("2026-11-04T00:00:00.000Z");
const rowFor = (id, projectId) => ({
  id, blockerCommentId: null, waitingOnUserId: null, ticketNumber: `HTPR-${id}`, uniqueIndex: id,
  title: `Task ${id}`, section: "Bugs", description_: null, sectionId: null, parentTaskId: null,
  projectId, project: { id: projectId, title: "Board", staleWarnDays: 1, staleHotDays: 3 }, parentTask: null,
  status: "Normal", priority: { Priority_Value: "Medium" }, dueDate: null, createdAt: at, updatedAt: at,
  permanentlyDeleteAt: null, sectionChangedAt: null, lastCommentAt: null, agent: null, assignees: [],
  taskLabels: [], savedContent: [], subTasks: [],
});

function fixture({ projects = [{ id: 15 }, { id: 16 }], rows = [rowFor(11, 15), rowFor(12, 16)] } = {}) {
  const events = [];
  const gates = { count: deferred(), done: deferred(), comments: deferred(), blockers: deferred(), previous: deferred() };
  const projectFindMany = [];
  const taskFindMany = [];
  const gated = (name, value) => (...args) => {
    events.push(name);
    if (args.some((arg) => Array.isArray(arg) && arg.length === 0)) return Promise.resolve(value);
    return gates[name].promise.then(() => value);
  };
  class NextResponse {
    static json(body, init = {}) { return Object.assign(new NextResponse(), { body, status: init.status ?? 200 }); }
  }
  const prisma = {
    project: {
      findMany: async (args) => {
        projectFindMany.push(args);
        return projects;
      },
    },
    task: {
      count: gated("count", rows.length),
      findMany: async (args) => {
        taskFindMany.push(args);
        events.push("findMany");
        return rows;
      },
    },
  };
  const route = load("src/lib/mcp/operations/tasks/operation.ts", {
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
      previousTicketNumbersFor: gated("previous", undefined),
      withPreviousTicketNumbers: (task) => task,
    },
    "@/lib/mcp/pagination/cursor": { encodeCursor: () => null, decodeCursor: () => null },
    "@/lib/mcp/priorityFilter": { parsePriorityFilter: () => [] },
    "@/lib/ai/chatStream/request": { statusSchema: z.string(), sortOrderSchema: z.string() },
    "@/utils/controllers/notifications/inboxZero": { loadDoneTitlesByProject: gated("done", new Map()) },
    "@/utils/controllers/tasks/userCommentCounts": { userCommentCountsByTaskId: gated("comments", new Map()) },
    "@/utils/controllers/tasks/attachOpenBlockingTasks": {
      attachOpenBlockingTasks: (tasks) => gated("blockers", tasks.map((task) => ({ ...task, blockingTasks: [] })))(tasks),
    },
  });
  const get = (params) => route.GET({ nextUrl: { searchParams: new URLSearchParams(params) } });
  const openAll = () => Object.values(gates).forEach((gate) => gate.resolve());
  return { get, events, gates, openAll, projectFindMany, taskFindMany };
}

test("named board lookup queries only that board and returns 403 when it is inaccessible", async () => {
  const f = fixture({ projects: [] });
  const response = await f.get({ project_id: "999" });
  assert.equal(response.status, 403);
  assert.deepEqual(response.body, { success: false, error: "Project not found or access denied" });
  assert.equal(f.projectFindMany.length, 1);
  assert.equal(f.projectFindMany[0].where.id, 999);
  assert.deepEqual(f.projectFindMany[0].where.status, { in: ["Normal", "Archive"] });
  assert.equal(f.taskFindMany.length, 0);
  assert.deepEqual(f.events, []);
});

test("list without a named board returns an empty 200 when the caller has no boards", async () => {
  const f = fixture({ projects: [] });
  const response = await f.get({});
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { success: true, tasks: [], total: 0, limit: 50, offset: 0, nextCursor: null });
  assert.equal(f.projectFindMany[0].where.id, undefined);
  assert.equal(f.projectFindMany[0].where.status, "Normal");
  assert.equal(f.taskFindMany.length, 0);
});

test("list starts every enrichment read in one wave while count is still pending", async () => {
  const f = fixture();
  const pending = f.get({});
  await settle();
  assert.deepEqual(new Set(f.events), new Set(["count", "findMany", "comments", "done", "blockers", "previous"]));
  f.openAll();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.tasks.map((task) => task.id), [11, 12]);
  assert.equal(response.body.total, 2);
});

test("empty page does not wait on the done column prefetch", async () => {
  const f = fixture({ rows: [] });
  const pending = f.get({ project_id: "15" });
  await settle();
  assert.ok(f.events.includes("done"));
  f.gates.count.resolve();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.tasks, []);
  assert.equal(response.body.total, 0);
});
