const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

test("readAgentChatTurn joins both owner and shared-team chat session lookups", async () => {
  const queries = [];
  const tx = {
    $queryRaw: async () => [{ id: "session-1" }],
    chatSession: {
      findFirst: async (query) => {
        queries.push(query);
        return queries.length === 1 ? null : { messages: [{ id: 4, role: "human", createdAt: new Date(0), isDelivered: true }], agentRuns: [] };
      },
    },
    chatMessage: { createMany: async () => ({ count: 0 }) },
  };
  const prisma = {
    chatMessage: { findFirst: async () => ({ role: "human", isDelivered: true, createdAt: new Date(0) }) },
    $transaction: async (callback) => callback(tx),
  };
  const { readAgentChatTurn } = load("src/lib/agentRuns/chatTurn.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/agents/teamChat": { accessibleAgentChatTurnWhere: () => ({ userId: 1 }), sharedTeamAgentChatWhere: () => ({ team: { members: { some: { userId: 1 } } } }) },
    "./model": { AGENT_CHAT_STOPPED_MESSAGE: "stopped", AGENT_CHAT_TIMEOUT_MESSAGE: "timeout", AGENT_RUN_STALE_AFTER_MS: 1000, NONTERMINAL_AGENT_RUN_STATUSES: ["RUNNING"], serializeAgentRun: (run) => run },
    "@/lib/agentWebhooks/outbox": { persistAgentRunStoppedWebhook: async () => null, publishAgentWebhookDeliveries: async () => {} },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: async () => {} },
  });
  const result = await readAgentChatTurn({ source: "browser", userId: 1, displayName: "Owner" }, "session-1", new Date(10000));
  assert.deepEqual(result, { awaiting: false, run: null });
  assert.equal(queries.length, 2);
  for (const query of queries) assert.equal(query.relationLoadStrategy, "join");
  assert.equal(queries[0].where.userId, 1);
  assert.ok(queries[1].where.team);
});

function loadAddComment(prisma) {
  return load("src/lib/ai/tools/addComment.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html },
    "./schemas": { inlineAgentImageFields: () => ({}) },
    "@/lib/ai/bulkConfirmation": { requireCrossMessageConfirmation: async () => "confirmed" },
    "@/app/api/ai/chat/stream/bulkTools": { resolveBulkTaskTargets: () => [{ task_id: 7 }], buildBulkOperationKey: () => "key", bulkOperationSubjectKeys: () => [] },
    "@/lib/ai/tools/constants": { TOOL_TASK_ID_DESCRIPTION: "", MAX_BULK_TOOL_TARGETS: 50, bulkTaskTargetCount: () => 1 },
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/boards/links": { buildMcpTaskUrl: () => "detail" },
    "@/utils/controllers/comments/processMentions": { convertPlainTextMentionsToHtml: (text) => text, resolveTextMentions: async (text) => text },
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (text) => text },
    "@/utils/controllers/comments/linkifyTicketRefs": { linkifyTicketRefs: async (text) => text },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async () => ({ id: 55, text: "hi" }) },
    "@/lib/mcp/operations/comments/agentLog": { AGENT_LOG_NOTE: "", AGENT_LOG_NO_FILES: "", AGENT_LOG_NO_TEXT: "", AGENT_LOG_UNAVAILABLE: "", agentLogText: async () => "", writeAgentLogEntry: async () => ({ status: "written" }) },
    "@/utils/controllers/urls/extractUrlsFromContent": { buildMcpImageUrls: () => [], persistUrlsForComment: async () => {} },
    "@/lib/realtime/server": { broadcastTaskComment: () => {} },
    "@/lib/ai/chatStream/prompt": { COMMENT_TASK_LINK_RULE: "" },
    "@/lib/ai/tools/execution": { withToolErrors: (fn) => fn, resolveTaskForTool: async () => ({ task: { id: 7 } }) },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value, commentInclude: () => ({ creator: true }), mapCommentToResponse: (value) => value, applyDurableCommentAttribution: (value) => value },
    "@/lib/ai/chatStream/errors": { errorMessage: (error) => error.message },
  });
}

test("createAddCommentTool joins the comment detail read", async () => {
  const commentQueries = [];
  const prisma = {
    user: { findUnique: async () => ({ id: 1, email: "a@example.test", displayName: "A", photoURL: null }) },
    task: { findUnique: async ({ where }) => ({ id: where.id, title: "Task", userId: 2, projectId: 9, uniqueIndex: 4 }) },
    comment: { findUnique: async (query) => { commentQueries.push(query); return null; } },
  };
  const { createAddCommentTool } = loadAddComment(prisma);
  const tool = createAddCommentTool({ user: { id: 1 }, actingAgentId: null, body: {}, sendStatus() {}, confirmationSessionId: "chat-1", bulkPreviewsIssued: new Set() }).hypertask_add_comment;
  const result = await tool.execute(tool.inputSchema.parse({ task_id: 7, text: "hi" }));
  assert.equal(result.success, true);
  assert.equal(commentQueries.length, 1);
  assert.equal(commentQueries[0].relationLoadStrategy, "join");
  assert.deepEqual(commentQueries[0].where, { id: 55 });
});

function loadUpdater(prisma) {
  return load("src/lib/ai/tools/updateOneTask.ts", {
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/tasks/single": { updateTaskSingle: async () => ({ status: 200 }) },
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove": { default: async () => {} },
    "@/utils/controllers/activities/createArchiveActivity": { default: async () => {} },
    "@/utils/controllers/tasks/duedateQueue": { cancelDueDateJob: async () => {}, scheduleDueDateJob: async () => {} },
    "@/utils/controllers/activities/createTaskDueDateActivity": { default: async () => {} },
    "@/lib/mcp/tasks/services": { setTaskLabels: async () => {}, mutateTaskLabels: async () => {} },
    "@/lib/mcp/tasks/mappers": { taskDetailInclude: () => ({}) },
    "@/lib/realtime/server": { broadcastBoardChange: () => {}, broadcastTaskChange: () => {} },
    "@/utils/generateRank": { default: () => "rank" },
    "@/lib/ai/tools/execution": { resolveTaskForTool: async () => ({ task: { id: 7, projectId: 9, uniqueIndex: 4, title: "Old" } }) },
    "@/lib/ai/tools/helpers": { buildActivityUser: (user) => user, sanitizeForJson: (value) => value, mapTaskToDetail: (value) => value, applyPriorityUpdate: async () => ({}), applyEstimateUpdate: async () => ({}) },
    "./updateTaskSchema": { updateTaskSchema: {} },
  });
}

const updaterTask = { id: 7, projectId: 9, uniqueIndex: 4, title: "New" };

test("createTaskUpdater overlaps user and task reads and joins the detail read", async () => {
  const userRead = deferred();
  const taskRead = deferred();
  const calls = [];
  let detailQuery = null;
  const prisma = {
    user: { findUnique: async () => { calls.push("user"); await userRead.promise; return { id: 1, email: "a@example.test", displayName: "A", photoURL: null }; } },
    task: {
      findUnique: async (query) => {
        if (query.include) { detailQuery = query; return updaterTask; }
        calls.push("task");
        await taskRead.promise;
        return { section: "Todo", sectionId: 3, status: "Normal", dueDate: null };
      },
    },
  };
  const { createTaskUpdater } = loadUpdater(prisma);
  const pending = createTaskUpdater({ user: { id: 1 }, actingAgentId: null, body: {} }, { title: "New" })({ task_id: 7 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.sort(), ["task", "user"]);
  taskRead.resolve();
  userRead.resolve();
  const result = await pending;
  assert.equal(result.success, true);
  assert.ok(detailQuery);
  assert.equal(detailQuery.relationLoadStrategy, "join");
});

test("createTaskUpdater keeps user-not-found precedence over task-not-found", async () => {
  for (const user of [null, { id: 1, email: "a@example.test", displayName: "A", photoURL: null }]) {
    const prisma = { user: { findUnique: async () => user }, task: { findUnique: async () => null } };
    const { createTaskUpdater } = loadUpdater(prisma);
    const result = await createTaskUpdater({ user: { id: 1 }, actingAgentId: null, body: {} }, { title: "New" })({ task_id: 7 });
    assert.equal(result.success, false);
    assert.equal(result.error, user ? "Task not found" : "User not found");
  }
});

test("createTaskCore joins the created task read", async () => {
  const createQueries = [];
  const createdRow = { id: 42, ticketNumber: "QA-1", projectId: 15, title: "Task", status: "Normal", dueDate: null, startDate: null, sectionId: 1, section: "Todo", priority: null, project: { teamId: null, firstTaskPointerTaskId: null } };
  const tx = { task: { create: async (query) => { createQueries.push(query); return { ...createdRow, ...query.data }; } } };
  const prisma = {
    project: { findUnique: async () => ({ name: "project-15", title: "Board", status: "Normal" }) },
    task: { findFirst: async () => null }, team_Activity: { update: async () => {} }, drafts: { create: async () => {} },
  };
  const writeTask = async (_db, _actor, createTask) => ({ result: (await createTask(tx)).result, boardWebhookDeliveryIds: [] });
  const { createTaskCore } = load("src/utils/controllers/tasks/createTaskCore.ts", {
    "@/lib/prisma": { default: prisma },
    "@vercel/functions": { waitUntil: () => {} },
    "./create": { getUniqueTaskCount: async () => 0 },
    "@/utils/generateRank": { default: () => "A1" },
    "@/lib/mcp/normalizeBlockHtml": { normalizeBlockHtml: (html) => html },
    "@/utils/controllers/projects/archivedBoardTickets": { assertBoardTakesNewTickets: async () => {} },
    "@/utils/controllers/description/common-description-create": { default: async (data) => ({ id: "description-1", taskId: data.taskId, content: data.content }) },
    "@/lib/constants/constants": { PriorityConstants: [], EstimateConstants: [] },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" },
    "@/lib/mcp/webhooks/taskEvents": { createTaskWithBoardWebhookOutbox: writeTask, createProvisionedTaskWithBoardWebhookOutbox: writeTask },
    "@/lib/mcp/webhooks/outbox": { publishBoardWebhookDeliveries: async () => {} },
    "@/lib/agentWebhooks/outbox": { emitAgentTaskCreatedWebhook: async () => {}, markAgentTaskCreatedReady: async () => {}, persistAgentTaskCreatedPending: async () => {} },
  });
  const result = await createTaskCore({ title: "Task", description: "<p>Body</p>", userId: 6, creationChannel: "agent", projectId: 15, sectionId: 1, sectionTitle: "Todo", projectIdentifier: "QA" });
  assert.equal(result.task.id, 42);
  assert.equal(createQueries.length, 1);
  assert.equal(createQueries[0].relationLoadStrategy, "join");
});
