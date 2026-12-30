const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadHelpers(prisma) {
  return loadModule("src/lib/ai/tools/helpers.ts", {
    "@prisma/client": { Prisma: {} },
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/agents": {},
    "@/lib/auth/agentTeamScope": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/constants/constants": { PriorityConstants: [], EstimateConstants: [] },
    "@/utils/controllers/activities/CreatePriorityActivity": { default: async () => {} },
    "@/utils/controllers/activities/createEstimateActivity": { default: async () => {} },
    "@/lib/mcp/tasks/mappers": {},
    "@/lib/agents/publicAgent": {},
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [] },
    "@/lib/mcp/attachments/constants": {},
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {},
  });
}

function draftHarness({ existing = null, hasAccess = true } = {}) {
  const calls = { findFirst: [], findDraft: [], create: [], update: [] };
  const { createDraftTool } = loadModule("src/lib/ai/tools/draft.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": { default: { drafts: {
      findFirst: async (args) => { calls.findFirst.push(args); return existing; },
      create: async (args) => { calls.create.push(args); return { id: 2 }; },
      update: async (args) => { calls.update.push(args); return { id: args.where.id }; },
    } } },
    "@/lib/ai/tools/helpers": {
      sanitizeForJson: (value) => value,
      mapDraftToResponse: (draft) => draft,
      findDraftWithAccess: async (...args) => {
        calls.findDraft.push(args);
        return { id: args[0], userId: 42, type: "Description", task: { projectId: 15, project: {} } };
      },
      userHasProjectAccess: () => hasAccess,
    },
    "@/lib/ai/tools/execution": {
      withToolErrors: (execute) => execute,
      resolveTaskForTool: async () => ({ task: { id: 7, projectId: 15 } }),
    },
    "./schemas": { inlineAgentImageFields: () => ({}) },
    "@/lib/agents/writingEnforcement": {},
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (text) => text },
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (text) => text },
    "@/utils/controllers/comments/linkifyTicketRefs": {},
    "@/utils/helperFunctions/multiPages/multipages.functions": {},
    "@/utils/controllers/comments/createCommentService": {},
    "@/utils/controllers/urls/extractUrlsFromContent": {},
    "@/lib/realtime/server": {},
    "@/utils/controllers/tasks/single": {},
    "@/lib/ai/chatStream/prompt": { COMMENT_TASK_LINK_RULE: "" },
    "@/lib/ai/tools/constants": { TOOL_TASK_ID_DESCRIPTION: "Task ID" },
  });
  const { execute } = createDraftTool({ user: { id: 42 }, sendStatus() {} }).hypertask_draft;
  return { calls, execute };
}

test("a draft lookup reads only the needed task fields and the caller's membership", async () => {
  const queries = [];
  const { findDraftWithAccess } = loadHelpers({
    drafts: { findUnique: async (args) => { queries.push(args); return null; } },
  });
  await findDraftWithAccess(5, 42);
  await findDraftWithAccess(5);

  const taskQuery = (members) => ({
    select: {
      id: true,
      projectId: true,
      ticketNumber: true,
      project: { select: { ownerId: true, members } },
    },
  });
  assert.deepEqual(queries.map((query) => query.relationLoadStrategy), ["join", "join"]);
  assert.deepEqual(queries[0].include.task, taskQuery({ where: { userId: 42 }, take: 1, select: { userId: true } }));
  assert.deepEqual(queries[1].include.task, taskQuery({ select: { userId: true } }));
  assert.deepEqual(queries[0].include.user, { select: { id: true, email: true, displayName: true } });
});

test("creating a draft looks up only the existing draft id and still replaces it", async () => {
  const input = { action: "create", task_id: 7, draft_type: "description", text: "Hi" };
  const fresh = draftHarness();
  assert.deepEqual((await fresh.execute(input)).draft, { id: 2 });
  assert.deepEqual(fresh.calls.findFirst, [
    { where: { taskId: 7, type: "Description", userId: 42 }, select: { id: true } },
  ]);

  const replaced = draftHarness({ existing: { id: 3 } });
  assert.deepEqual((await replaced.execute(input)).draft, { id: 3 });
  assert.deepEqual(replaced.calls.update[0].where, { id: 3 });
  assert.equal(replaced.calls.create.length, 0);
});

test("updating a draft checks access for the caller and refuses before writing", async () => {
  const input = { action: "update", draft_id: 3, text: "Hi again" };
  const allowed = draftHarness();
  assert.deepEqual((await allowed.execute(input)).draft, { id: 3 });
  assert.deepEqual(allowed.calls.findDraft, [[3, 42]]);

  const refused = draftHarness({ hasAccess: false });
  assert.equal((await refused.execute(input)).error, "Permission denied");
  assert.equal(refused.calls.update.length, 0);
});
