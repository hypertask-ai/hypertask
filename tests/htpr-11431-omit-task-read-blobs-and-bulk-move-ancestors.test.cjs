const test = require("node:test");
const assert = require("node:assert/strict");
const { z } = require("zod");
const { load } = require("./task-route-loader.cjs");

test("the chat ticket reader leaves the description JSON in the database", async () => {
  const queries = [];
  const { createGetTasksTool } = load("src/lib/ai/tools/getTasks.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": { default: { task: { findMany: async (args) => {
      queries.push(args);
      return [{ id: 7, projectId: 15, uniqueIndex: 7, ticketNumber: "HTPR-7", title: "Ticket" }];
    } } } },
    "@/utils/controllers/projects/getAllIncludes": { ["getProject" + "Where"]: () => ({}), blockedByRelationsInclude: () => ({}) },
    "@/utils/controllers/tasks/attachOpenBlockingTasks": { attachOpenBlockingTasks: async (tasks) => tasks },
    "@/lib/mcp/tasks/mappers": { taskMcpGetInclude: () => ({}) },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, tasks) => tasks },
    "@/lib/ai/tools/helpers": {
      sanitizeForJson: (value) => value,
      mapTaskToMcpGetResponse: ({ id, title }) => ({ id, title }),
    },
  });
  const tool = createGetTasksTool({ user: { id: 6 }, sendStatus: () => {}, send: () => false }).hypertask_get_tasks;
  const output = await tool.execute({ task_ids: [7] });
  assert.equal(output.success, true);
  assert.equal(output.tasks[0].title, "Ticket");
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].omit, { descriptionJson: true });
  assert.equal(queries[0].relationLoadStrategy, "join");
});

test("MCP ticket reads leave the description JSON in the database for live and moved keys", async () => {
  const queries = [];
  const rows = [
    { id: 11, projectId: 15, uniqueIndex: 11, ticketNumber: "HTPR-11", title: "Live" },
    { id: 12, projectId: 20, uniqueIndex: 4, ticketNumber: "FLEET-4", title: "Moved" },
  ];
  class NextResponse {
    static json(body, init = {}) { return Object.assign(new NextResponse(), { body, status: init.status ?? 200 }); }
  }
  const { GET } = load("src/lib/mcp/operations/tasks/operation.ts", {
    "next/server": { NextResponse },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 6, email: "person@example.test" }, agentId: null }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/prisma": { default: { task: { findMany: async (args) => {
      queries.push(args);
      return queries.length === 1 ? [rows[0]] : [rows[1]];
    } } } },
    "@/utils/controllers/projects/getAllIncludes": { ["getProject" + "Where"]: () => ({}) },
    "@/lib/mcp/agents": { mcpVisibleAgentSelect: () => ({}), mapVisibleMcpAgent: () => undefined },
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
    "@/lib/mcp/tasks/mappers": {
      mcpTaskLabelSelect: {},
      taskMcpGetInclude: () => ({}),
      mapTaskToMcpGetResponse: ({ id, title }) => ({ id, title }),
    },
    "@/lib/mcp/tasks/resolveTask": {
      taskIdentifierErrorResponse: () => null,
      findTaskByIdentifier: async (_user, { ticket_number }) => ticket_number === "HTPR-4" ? { id: 12 } : null,
      findReusedKeyCollisions: async () => [],
    },
    "@/lib/mcp/tasks/previousTicketNumbers": {
      previousTicketNumbersFor: async () => undefined,
      withPreviousTicketNumbers: (task) => task,
    },
    "@/lib/mcp/pagination/cursor": { encodeCursor: () => null, decodeCursor: () => null },
    "@/lib/mcp/priorityFilter": { parsePriorityFilter: () => [] },
    "@/lib/ai/chatStream/request": { statusSchema: z.string(), sortOrderSchema: z.string() },
    "@/lib/mcp/skills/context": { getMcpSkillContext: async () => null },
    "@/lib/pullRequests/taskPullRequests": { refreshTaskPullRequests: async () => [] },
    "@/utils/controllers/notifications/inboxZero": { loadDoneTitlesByProject: async () => new Map() },
    "@/utils/controllers/tasks/userCommentCounts": { userCommentCountsByTaskId: async () => new Map() },
    "@/utils/controllers/tasks/attachOpenBlockingTasks": { attachOpenBlockingTasks: async (tasks) => tasks },
  });
  const response = await GET({ nextUrl: { searchParams: new URLSearchParams({ ticket_number: "HTPR-11,HTPR-4" }) } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.tasks.map(({ title }) => title), ["Live", "Moved"]);
  assert.equal(queries.length, 2);
  for (const query of queries) {
    assert.deepEqual(query.omit, { descriptionJson: true });
    assert.equal(query.relationLoadStrategy, "join");
  }
});

function bulkMove(rows) {
  const tasks = rows.map(([id, parentTaskId, projectId = 10]) => ({ id, parentTaskId, projectId }));
  const sourceReads = [];
  const moves = [];
  const { POST } = load("src/lib/api/task-writes/bulk-move-board.ts", {
    "./route": { taskWriteRoute: (options) => (body) => options.operation(body, { session: { userId: 6, teamScope: null }, currentUser: { id: 6 } }) },
    "@/lib/auth/sessionUserRecord": {},
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/utils/controllers/projects/getAllIncludes": { ["taskWrite" + "AccessWhere"]: () => ({}) },
    "@/utils/controllers/tasks/moveToDifferentBoard": { moveTaskToDifferentBoard: async ({ taskId }) => {
      moves.push(taskId);
      const family = new Set([taskId]);
      for (const id of family) for (const task of tasks) if (task.parentTaskId === id) family.add(task.id);
      for (const task of tasks) if (family.has(task.id)) task.projectId = 20;
      return { success: true };
    } },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 10 }) },
      section: { findFirst: async () => ({ id: 30 }) },
      task: {
        findFirst: async ({ where }) => tasks.find((task) => task.id === where.id && task.projectId === where.projectId) ?? null,
        findMany: async ({ where }) => {
          if (where.projectId === 10) {
            assert.ok(sourceReads.length < 10, "source reads must stop");
            sourceReads.push(where.id?.in);
          }
          return tasks
            .filter((task) => task.projectId === where.projectId && (!where.id || where.id.in.includes(task.id)))
            .map(({ id, parentTaskId }) => ({ id, parentTaskId }));
        },
      },
    } },
  });
  const request = async (ids) => {
    const response = await POST({ ids, sourceProjectId: 10, projectId: 20, sectionId: 30 });
    assert.equal(response.status, 200);
    return response.json();
  };
  return { request, sourceReads, moves };
}

test("a bulk move reads only the selected tickets and their ancestors", async () => {
  const board = bulkMove([[1, null], [2, 1], [3, 2], [4, null], [5, 4], [6, null]]);
  const result = await board.request([3, 3, 6]);
  assert.deepEqual(board.sourceReads, [[3, 6], [2], [1]]);
  assert.deepEqual(board.moves, [3, 6]);
  assert.deepEqual(result, { movedIds: [3, 6], failedIds: [], issues: [] });
});

test("a selected ancestor carries its selected descendant through an unselected parent", async () => {
  const board = bulkMove([[1, null], [2, 1], [3, 2], [4, null]]);
  const result = await board.request([3, 1]);
  assert.deepEqual(board.sourceReads, [[3, 1], [2]]);
  assert.deepEqual(board.moves, [1]);
  assert.deepEqual(result, { movedIds: [1, 3], failedIds: [], issues: [] });
});

test("a parent cycle ends and still moves the selected ticket", async () => {
  const board = bulkMove([[1, 3], [2, 1], [3, 2]]);
  const result = await board.request([1]);
  assert.deepEqual(board.sourceReads, [[1], [3], [2]]);
  assert.deepEqual(board.moves, [1]);
  assert.deepEqual(result, { movedIds: [1], failedIds: [], issues: [] });
});

test("tickets missing from the source board are reported and ancestors on other boards are not followed", async () => {
  const board = bulkMove([[1, null, 40], [2, 1, 40], [3, 2]]);
  const result = await board.request([3, 99]);
  assert.deepEqual(board.sourceReads, [[3, 99], [2]]);
  assert.deepEqual(board.moves, [3]);
  assert.deepEqual(result, {
    movedIds: [3],
    failedIds: [99],
    issues: [{ id: 99, message: "Ticket is no longer accessible on the source board." }],
  });
});
