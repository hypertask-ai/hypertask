const assert = require("node:assert/strict");
const test = require("node:test");
const { z } = require("zod");
const { loadModule } = require("./helpers/loadModule.cjs");

const created = new Date("2026-12-27T10:00:00.000Z");
const owner = { id: 6, email: "owner@example.com", displayName: "Owner" };
const board = { id: 15, name: "board", title: "Board" };
const projectView = { default_view_id: "view-1", project: board };
const view = {
  id: "view-1",
  userId: 6,
  project_view_id: "project-view-1",
  title: "Open work",
  slug: "open-work",
  visibility: "Public",
  createdAt: created,
  lastUsedAt: created,
  owner,
  ViewLastUsed: [],
  project_view: projectView,
};

function recordingRead(result) {
  const queries = [];
  return {
    queries,
    read: async (query) => {
      queries.push(query);
      return result;
    },
  };
}

function assertJoinedOnce(queries) {
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
}

function loadTool(file, prisma, stubs = {}) {
  return loadModule(`src/lib/ai/tools/${file}.ts`, {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "@/lib/ai/chatStream/request": {
      statusSchema: z.enum(["Normal", "Archive", "Deleted"]),
      sortOrderSchema: z.enum(["asc", "desc"]),
    },
    "@/lib/ai/tools/execution": { withToolErrors: (execute) => execute },
    "@/lib/ai/tools/helpers": {
      sanitizeForJson: (value) => value,
      stripInlineDataUris: (value) => value,
      assertAccessibleProject: async () => true,
      mapViewToResponse: ({ id, title }, { project }) => ({ id, title, projectId: project.id }),
      mapTaskToMcpGetResponse: ({ id, title }) => ({ id, title, sub_tasks: [] }),
    },
    ...stubs,
  });
}

function run(tool, input) {
  return tool.execute(tool.inputSchema.parse(input));
}

const context = { sendStatus: () => undefined, user: { id: 6 }, actingAgentId: null };

test("the task context joins the ticket, its recent comments and its related tickets", async () => {
  const task = recordingRead({ id: 42, title: "Ticket" });
  const relations = recordingRead([
    {
      sourceTaskId: 42,
      targetTaskId: 43,
      relationType: "RELATED",
      sourceTask: { id: 42 },
      targetTask: { id: 43 },
    },
  ]);
  const commentQueries = [];
  const { createTaskContextTool } = loadTool(
    "taskContext",
    {
      task: { findFirst: task.read },
      taskRelations: { findMany: relations.read },
      comment: {
        count: async () => 1,
        findMany: async (query) => {
          commentQueries.push(query);
          return query.select.creator
            ? [{ id: 55, text: "Ready", createdAt: created, agentDisplayName: null, creator: owner, agent: null }]
            : [];
        },
      },
    },
    {
      "@/lib/mcp/tasks/resolveTask": { findTaskByIdentifier: async () => ({ id: 42, projectId: 15 }) },
      "@/lib/mcp/tasks/relatedTaskContext": {
        relatedTaskContextSelect: () => ({ id: true }),
        mapRelatedTaskContext: async ({ id }) => ({ id, agentActivities: [] }),
        loadTaskAgentActivities: async () => [],
      },
      "@/lib/mcp/tasks/mappers": { taskMcpGetInclude: () => ({ labels: true }) },
      "@/lib/mcp/agents": { mcpVisibleAgentSelect: () => ({ id: true }), mapVisibleMcpAgent: () => null },
      "@/lib/agents/publicAgent": { resolvePublicAgentDisplayName: () => null },
      "@/lib/mcp/tasks/extractPrLinks": { extractPrLinks: () => [] },
    },
  );

  const result = await run(createTaskContextTool(context).hypertask_task_context, { task_id: 42, project_id: 15 });

  assert.equal(result.success, true);
  assert.equal(result.task.title, "Ticket");
  assert.deepEqual(result.comments, [
    { id: 55, author: "Owner", text: "Ready", createdAt: "2026-12-27T10:00:00.000Z" },
  ]);
  assert.deepEqual(result.relatedTasks, [
    { id: 43, agentActivities: [], relationType: "RELATED", direction: "outgoing" },
  ]);
  assertJoinedOnce(task.queries);
  assertJoinedOnce(relations.queries);
  assertJoinedOnce(commentQueries.filter((query) => query.select.creator));
});

function listViewsTool(prisma) {
  const { createListViewsTool } = loadTool("listViews", prisma, {
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({}) },
  });
  return createListViewsTool(context).hypertask_list_views;
}

test("looking up one view joins its owner and board", async () => {
  const { queries, read } = recordingRead(view);

  const result = await run(listViewsTool({ view: { findFirst: read } }), { view_id: "view-1" });

  assert.deepEqual(result, { success: true, view: { id: "view-1", title: "Open work", projectId: 15 } });
  assertJoinedOnce(queries);
});

test("listing the views of one board joins their owners and board", async () => {
  const { queries, read } = recordingRead([view]);

  const result = await run(
    listViewsTool({ view: { count: async () => 1, findMany: read } }),
    { project_id: 15 },
  );

  assert.deepEqual(result.views, [{ id: "view-1", title: "Open work", projectId: 15 }]);
  assert.equal(result.total, 1);
  assertJoinedOnce(queries);
});

test("listing views across boards joins the default and applied views", async () => {
  const { queries, read } = recordingRead([
    {
      id: "project-view-1",
      default_view_id: "view-1",
      default_view: view,
      user_project_views: [{ appliedView: { ...view, id: "view-2", title: "Mine" } }],
      project: board,
    },
  ]);

  const result = await run(
    listViewsTool({
      project: { findMany: async () => [{ id: 15 }] },
      project_View: { findMany: read },
    }),
    {},
  );

  assert.deepEqual(result.views, [{ id: "view-2", title: "Mine", projectId: 15 }]);
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { projectId: { in: [15] } });
});

test("getting a saved view joins its owner, last use and board", async () => {
  const { queries, read } = recordingRead(view);
  const { createGetViewTool } = loadTool("getView", { view: { findFirst: read } }, {
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {
      getViewUrl: (projectId, slug) => `/${projectId}/${slug}`,
    },
  });

  const result = await run(createGetViewTool(context).hypertask_get_view, { viewId: "view-1" });

  assert.equal(result.success, true);
  assert.equal(result.view.url, "/15/open-work");
  assert.deepEqual(result.view.owner, owner);
  assert.deepEqual(result.view.project, board);
  assert.equal(result.view.is_default, true);
  assertJoinedOnce(queries);
});

test("listing boards joins owners, columns, labels and counts and keeps the access filter", async () => {
  const { queries, read } = recordingRead([
    {
      ...board,
      description: null,
      ownerId: 6,
      owner,
      status: "Normal",
      sections: [],
      section: [{ id: 101, section_title: "Todo" }],
      labels: [{ id: "label-1", value: "Speed" }],
      createdAt: created,
      _count: { members: 2, tasks: 3 },
    },
  ]);
  const { createListProjectsTool } = loadTool("listProjects", {
    project: { count: async () => 1, findMany: read },
  });

  const result = await run(createListProjectsTool(context).hypertask_list_projects, {});

  assert.equal(result.total, 1);
  const [project] = result.projects;
  assert.deepEqual(project.owner, owner);
  assert.deepEqual(project.sections, [{ id: 101, section_title: "Todo" }]);
  assert.deepEqual(project.labels, [{ id: "label-1", name: "Speed" }]);
  assert.equal(project.memberCount, 2);
  assert.equal(project.taskCount, 3);
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { status: "Normal", AND: [{ ownerId: 6 }] });
});

test("the next tasks scan joins priorities, labels and blockers", async () => {
  const { queries, read } = recordingRead([
    {
      id: 42,
      ticketNumber: "TST-42",
      title: "Ticket",
      section: "Todo",
      priority: { Priority_Value: "High" },
      dueDate: null,
      createdAt: created,
      taskLabels: [{ label: { id: "label-1", value: "Speed" } }],
      relatedFromTasks: [],
      relatedToTasks: [],
    },
  ]);
  const { createNextTasksTool } = loadTool(
    "nextTasks",
    {
      project: { findFirst: async () => ({ id: 15, section: [] }) },
      task: { findMany: read },
    },
    {
      "@/app/api/ai/chat/stream/bulkTools": { buildLimitedScanMetadata: () => ({ truncated: false }) },
      "@/utils/controllers/notifications/inboxZero": { loadDoneTitlesByProject: async () => new Map() },
      "@/lib/mcp/boards/columnRole": { columnRole: () => "todo" },
      "@/lib/mcp/tasks/priorityScore": { priorityScore: () => 7 },
      "@/lib/mcp/tasks/otherAgentAssignee": { otherAgentAssigneeWhere: () => ({}) },
      "@/lib/mcp/tasks/takenWork": { hasOpenRecordedBlocker: () => false, takenWorkWhere: () => ({}) },
      "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, page) => page },
    },
  );

  const result = await run(createNextTasksTool(context).hypertask_next_tasks, { project_id: 15 });

  assert.equal(result.success, true);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].priority, "High");
  assert.equal(result.tasks[0].score, 7);
  assert.deepEqual(result.tasks[0].labels, [{ id: "label-1", name: "Speed" }]);
  assertJoinedOnce(queries);
});

test("the inbox archive preview joins each message with its comment and ticket", async () => {
  const queries = [];
  const message = {
    id: 1,
    taskId: 42,
    type: "Comment",
    createdAt: created,
    message: null,
    comment: { id: 55, text: "Ready" },
    task: { id: 42, title: "Ticket", ticketNumber: "TST-42", projectId: 15, uniqueIndex: 42 },
  };
  const notification = {
    findMany: async (query) => {
      queries.push(query);
      return query.where.id.in?.includes(message.id) ? [message] : [];
    },
  };
  const { createInboxArchiveTool } = loadTool(
    "inboxArchive",
    { $transaction: async (work) => work({ notification }) },
    {
      "@/lib/ai/bulkConfirmation": { requireCrossMessageConfirmation: async () => "preview" },
      "./inboxListReceipt": {
        inboxListCoversBatch: async () => true,
        recordPendingInboxArchive: async () => undefined,
        readPendingInboxArchive: async () => null,
      },
      "@/lib/realtime/server": { broadcastInboxChange: async () => undefined },
    },
  );
  const tool = createInboxArchiveTool({
    ...context,
    confirmationSessionId: "chat-1",
    bulkPreviewsIssued: new Set(),
  }).hypertask_inbox_archive;

  const result = await run(tool, { notification_ids: [1] });

  assert.equal(result.confirmation_required, true);
  assert.deepEqual(result.notifications, [{ ...message, sibling: false }]);
  assert.deepEqual(queries.map((query) => query.relationLoadStrategy), ["join", "join"]);
});
