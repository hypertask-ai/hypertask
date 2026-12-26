const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const recorder = (result) => {
  const calls = [];
  return { calls, query: async (args) => { calls.push(args); return result; } };
};

test("AI task reads join their relations", async () => {
  const tasks = recorder([{ id: 7, projectId: 15, uniqueIndex: 3, ticketNumber: "HTPR-3" }]);
  const { createGetTasksTool } = loadModule("src/lib/ai/tools/getTasks.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": { default: { task: { findMany: tasks.query } } },
    "@/lib/blockingTasks": { mapOpenBlockingTasksForRead: (blockers) => blockers },
    "@/utils/controllers/projects/getAllIncludes": {
      blockedByRelationsInclude: () => ({}),
      getProjectWhere: () => ({}),
    },
    "@/utils/controllers/tasks/attachOpenBlockingTasks": { attachOpenBlockingTasks: async (rows) => rows },
    "@/lib/mcp/tasks/mappers": { taskMcpGetInclude: () => ({}) },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, rows) => rows },
    "@/lib/ai/tools/helpers": {
      sanitizeForJson: (value) => value,
      mapTaskToMcpGetResponse: ({ id }) => ({ id }),
    },
  });

  const output = await createGetTasksTool({ user: { id: 6 }, sendStatus: () => {}, send: () => false })
    .hypertask_get_tasks.execute({ task_ids: [7] });

  assert.equal(output.success, true);
  assert.deepEqual(output.tasks, [{ id: 7, blockingTasks: [] }]);
  assert.deepEqual(tasks.calls.map((args) => args.relationLoadStrategy), ["join"]);
});

test("AI comment edits join relations before and after the write", async () => {
  const events = [];
  const comment = { id: 44, creatorId: 6, text: "Edited", task: { id: 91, projectId: 15, project: {} } };
  const { createUpdateCommentTool } = loadModule("src/lib/ai/tools/updateComment.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": {
      default: { comment: { findUnique: async (args) => { events.push(args.relationLoadStrategy); return comment; } } },
    },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (text) => text },
    "@/utils/controllers/comments/processMentions": {},
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (text) => text },
    "@/utils/controllers/comments/linkifyTicketRefs": { linkifyTicketRefs: async (text) => text },
    "@/utils/controllers/comments/updateCommentService": {
      updateCommentService: async ({ text }) => { events.push(`write:${text}`); },
    },
    "@/utils/controllers/urls/extractUrlsFromContent": { persistUrlsForComment: async () => {} },
    "@/lib/realtime/server": { broadcastTaskComment: async () => {} },
    "@/lib/ai/chatStream/prompt": { COMMENT_TASK_LINK_RULE: "" },
    "@/lib/ai/tools/execution": { withToolErrors: (handler) => handler },
    "@/lib/ai/tools/helpers": {
      userHasProjectAccess: () => true,
      validateMentionUsers: async () => null,
      commentInclude: () => ({}),
      mapCommentToResponse: ({ id, text }) => ({ id, text }),
      applyDurableCommentAttribution: (mapped) => mapped,
      sanitizeForJson: (value) => value,
    },
  });

  const output = await createUpdateCommentTool({ user: { id: 6 }, actingAgentId: null, sendStatus: () => {} })
    .hypertask_update_comment.execute({ comment_id: 44, text: "Edited" });

  assert.deepEqual(output, { success: true, comment: { id: 44, text: "Edited" } });
  assert.deepEqual(events, ["join", "write:Edited", "join"]);
});

test("shared board reads join their relations", async () => {
  const projects = recorder({ id: 10, tasks: [] });
  const { default: getProject } = loadModule("src/utils/controllers/share/getProject.ts", {
    "@/lib/prisma": {
      default: {
        invite: { findFirst: async () => ({ expired: false, projectId: 10, userId: 7 }) },
        project: { findFirst: projects.query },
      },
    },
    "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (task) => task },
    "@/utils/helperFunctions/helperFunctions": { getCurrentProject: () => null },
    "@/utils/helperFunctions/Views/FilterHelperFunctions": {},
    "@/utils/helperFunctions/Views/SubtaskHelperFunction": {},
    "@/utils/helperFunctions/Views/EmptySectionsHelperFunction": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeProjectBoardFilters: (project) => project },
    "../projects/getAllIncludes": { getProjectViewBaseInclude: () => ({}) },
    "@/lib/savedViews/boardDefaultSubtasks": { boardDefaultShowsSubtasks: async () => false },
  });

  const result = await getProject("share-1");

  assert.equal(result.status, 200);
  assert.equal(result.json.id, 10);
  assert.deepEqual(projects.calls.map((args) => args.relationLoadStrategy), ["join"]);
});
