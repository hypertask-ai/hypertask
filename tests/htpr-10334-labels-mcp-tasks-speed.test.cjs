const test = require("node:test");
const assert = require("node:assert/strict");
const { z } = require("zod");
const { load } = require("./task-route-loader.cjs");

const at = new Date("2026-11-04T00:00:00.000Z");
const row = {
  id: 11, blockerCommentId: null, waitingOnUserId: null, ticketNumber: "HTPR-11", uniqueIndex: 11,
  title: "Task 11", section: "Bugs", description_: null, sectionId: null, parentTaskId: null,
  projectId: 15, project: { id: 15, title: "Board", staleWarnDays: 1, staleHotDays: 3 }, parentTask: null,
  status: "Normal", priority: { Priority_Value: "Medium" }, dueDate: null, createdAt: at, updatedAt: at,
  permanentlyDeleteAt: null, sectionChangedAt: null, lastCommentAt: null, agent: null, assignees: [],
  taskLabels: [], savedContent: [], subTasks: [],
};

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture(post) {
  const findMany = [];
  class NextResponse {
    static json(body, init = {}) { return Object.assign(new NextResponse(), { body, status: init.status ?? 200 }); }
  }
  const prisma = {
    project: { findMany: async () => [{ id: 15 }] },
    task: {
      count: async () => {
        if (!post) return 1;
        post.events.push("count");
        return post.count.promise;
      },
      findMany: async (args) => {
        findMany.push(args);
        post?.events.push("findMany");
        return [row];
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
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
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
    "@/lib/mcp/tasks/resolveTask": { taskIdentifierErrorResponse: () => null, findTaskByIdentifier: async () => null },
    "@/lib/mcp/tasks/previousTicketNumbers": {
      previousTicketNumbersFor: async () => undefined,
      withPreviousTicketNumbers: (task) => task,
    },
    "@/lib/mcp/pagination/cursor": { encodeCursor: () => null, decodeCursor: () => null },
    "@/lib/mcp/priorityFilter": { parsePriorityFilter: () => [] },
    "@/lib/ai/chatStream/request": { statusSchema: z.string(), sortOrderSchema: z.string() },
    "@/utils/controllers/notifications/inboxZero": {
      loadDoneTitlesByProject: () => {
        if (!post) return Promise.resolve(new Map());
        post.events.push("done");
        return post.done.promise;
      },
    },
    "@/utils/controllers/tasks/userCommentCounts": {
      userCommentCountsByTaskId: () => {
        if (!post) return Promise.resolve(new Map());
        post.events.push("comments");
        return post.comments.promise;
      },
    },
    "@/utils/controllers/tasks/attachOpenBlockingTasks": {
      attachOpenBlockingTasks: (tasks) => {
        if (!post) return Promise.resolve(tasks);
        post.events.push("blockers");
        return post.blockers.promise;
      },
    },
  });
  return { findMany, route };
}

test("MCP task list keeps default relation loading and overlaps count with findMany and post-reads", async () => {
  const post = { events: [], count: deferred(), comments: deferred(), done: deferred(), blockers: deferred() };
  const f = fixture(post);
  const pending = f.route.GET({ nextUrl: { searchParams: new URLSearchParams({ project_id: "15" }) } });
  for (let i = 0; i < 20 && post.events.length < 5; i += 1) await Promise.resolve();
  for (const event of ["count", "findMany", "comments", "done", "blockers"]) assert.ok(post.events.includes(event));
  assert.equal(f.findMany[0].relationLoadStrategy, undefined);
  post.count.resolve(1);
  post.comments.resolve(new Map([[11, 2]]));
  post.done.resolve(new Map());
  post.blockers.resolve([{ ...row, blockingTasks: [] }]);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.body.tasks[0].commentCount, 2);
});

test("MCP single task GET joins relations", async () => {
  const f = fixture();
  const response = await f.route.GET({ nextUrl: { searchParams: new URLSearchParams({ task_id: "11" }) } });
  assert.equal(response.status, 200);
  assert.equal(f.findMany[0].relationLoadStrategy, "join");
});
