const test = require("node:test");
const assert = require("node:assert/strict");
const { z } = require("zod");
const { loadModule } = require("./helpers/loadModule.cjs");

const toolStub = { tool: (definition) => definition };
const requestStub = {
  statusSchema: z.string(),
  sortOrderSchema: z.enum(["asc", "desc"]),
};
const helpersStub = {
  getAccessibleProjectIds: async () => [15],
  normalizePriorityInput: () => [],
  sanitizeForJson: (value) => value,
  mapTaskSearchItem: (task) => task,
};

test("getCommentsForTask joins relation queries", async () => {
  const findManyArgs = [];
  const prisma = {
    comment: {
      count: async () => 0,
      findMany: async (args) => {
        findManyArgs.push(args);
        return [];
      },
    },
  };
  const { createGetCommentsForTaskTool } = loadModule("src/lib/ai/tools/getCommentsForTask.ts", {
    ai: toolStub,
    "@/lib/prisma": { default: prisma },
    "@/lib/ai/chatStream/request": requestStub,
    "@/lib/ai/tools/constants": { TOOL_TASK_ID_DESCRIPTION: "" },
    "@/lib/ai/tools/execution": { resolveTaskForTool: async () => ({ task: { id: 1, projectId: 15 } }) },
    "@/lib/ai/tools/helpers": {
      commentInclude: () => ({}),
      mapCommentToResponse: () => ({}),
      applyDurableCommentAttribution: (mapped) => mapped,
      sanitizeForJson: (value) => value,
    },
    "@/lib/mcp/comments/activityMetadata": { withActivityMetadata: (comment) => comment },
  });
  const tool = createGetCommentsForTaskTool({ user: { id: 6 }, sendStatus: () => {} }).hypertask_get_comments_for_task;
  const result = await tool.execute({ limit: 50, offset: 0, include_activity: false, sort_order: "desc" });
  assert.equal(result.success, true);
  assert.equal(findManyArgs.length, 1);
  assert.equal(findManyArgs[0].relationLoadStrategy, "join");
});

test("inboxList archived branch joins relation queries", async () => {
  const findManyArgs = [];
  const prisma = {
    notification: {
      count: async () => 0,
      findMany: async (args) => {
        findManyArgs.push(args);
        return [];
      },
    },
  };
  const { createInboxListTool } = loadModule("src/lib/ai/tools/inboxList.ts", {
    ai: toolStub,
    "@/lib/prisma": { default: prisma },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value },
    "@/app/api/ai/chat/stream/bulkTools": { buildCollectionMetadata: (total) => ({ total }) },
    "@/utils/controllers/notifications/getAll": {
      default: async () => ({ status: 200, json: { notifications: [] } }),
      notificationInboxInclude: () => ({}),
    },
    "@/utils/controllers/notifications/getStructuredInboxForAgent": {
      getStructuredInboxForAgent: async () => ({ ok: true, notifications: [] }),
    },
    "@/lib/nativeAgent/heartbeatTurnEnvelope": { isNotificationInHeartbeatWindow: () => true },
    "./inboxListReceipt": {
      recordInboxList: async () => "token",
      recordInboxCursor: async () => "cursor",
      readInboxCursor: async () => undefined,
      recordInboxContinuation: async () => {},
      readInboxContinuation: async () => undefined,
    },
  });
  const tool = createInboxListTool({
    user: { id: 985 },
    actingAgentId: null,
    confirmationSessionId: "session",
    sendStatus: () => {},
  }).hypertask_inbox_list;
  const result = await tool.execute({ limit: 50, offset: 0, continue: false, archived: true });
  assert.equal(result.success, true);
  assert.equal(findManyArgs.length, 1);
  assert.equal(findManyArgs[0].relationLoadStrategy, "join");
});

test("listTasks joins relation queries", async () => {
  const findManyArgs = [];
  const prisma = {
    task: {
      count: async () => 0,
      findMany: async (args) => {
        findManyArgs.push(args);
        return [];
      },
    },
  };
  const { createListTasksTool } = loadModule("src/lib/ai/tools/listTasks.ts", {
    ai: toolStub,
    "@/lib/prisma": { default: prisma },
    "@/lib/ai/chatStream/request": requestStub,
    "@/lib/ai/tools/helpers": helpersStub,
    "@/lib/mcp/listQuery": { ASSIGNED_TO_FILTER_MESSAGE: "", parseAssigneeFilter: () => ({ ok: false }) },
    "@/lib/mcp/agents": { mcpVisibleAgentSelect: () => ({}), mapVisibleMcpAgent: () => undefined },
    "@/lib/mcp/tasks/mappers": { mcpTaskUserCommentCount: {}, mapTaskDescriptionContent: () => "" },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, tasks) => tasks },
    "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (task) => task },
    "@/utils/controllers/projects/getAllIncludes": { blockedByRelationsInclude: () => ({ where: {}, select: {} }) },
  });
  const tool = createListTasksTool({ user: { id: 6 }, sendStatus: () => {} }).hypertask_list_tasks;
  const result = await tool.execute({ labels: [], status: "Normal", limit: 50, offset: 0, sort_by: "updatedAt", sort_order: "desc" });
  assert.equal(result.success, true);
  assert.equal(findManyArgs.length, 1);
  assert.equal(findManyArgs[0].relationLoadStrategy, "join");
});

test("searchTasks joins relation queries", async () => {
  const findManyArgs = [];
  const prisma = {
    task: {
      count: async () => 0,
      findMany: async (args) => {
        findManyArgs.push(args);
        return [];
      },
    },
  };
  const { createSearchTasksTool } = loadModule("src/lib/ai/tools/searchTasks.ts", {
    ai: toolStub,
    "@/lib/prisma": { default: prisma },
    "@/lib/ai/tools/helpers": helpersStub,
    "@/lib/mcp/agents": { mcpVisibleAgentSelect: () => ({}) },
    "@/lib/mcp/listQuery": { ASSIGNED_TO_FILTER_MESSAGE: "", parseAssigneeFilter: () => ({ ok: false }) },
    "@/app/api/ai/chat/stream/bulkTools": { buildSearchTotalMetadata: (total) => ({ total }) },
    "@/utils/controllers/search/document": { turbopufferSearchTaskIds: async () => [] },
  });
  const tool = createSearchTasksTool({ user: { id: 6 }, sendStatus: () => {} }).hypertask_search_tasks;
  const result = await tool.execute({ sort: "relevance", status: "Normal", limit: 10 });
  assert.equal(result.success, true);
  assert.equal(findManyArgs.length, 1);
  assert.equal(findManyArgs[0].relationLoadStrategy, "join");
});
