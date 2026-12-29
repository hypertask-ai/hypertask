const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const unexpectedCall = () => { throw new Error("unexpected call"); };

function gate() {
  const started = [];
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const wait = (name, value) => async () => {
    started.push(name);
    await opened;
    return value;
  };
  const settle = async (expected) => {
    for (let turn = 0; turn < 100 && started.length < expected; turn++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    return [...started].sort();
  };
  return { open, wait, settle };
}

const nativeAgent = {
  id: "agent-1", userId: 42, runtimeType: "NATIVE", revokedAt: null, displayName: "Helper",
  prompt: "Be brief", modelOptionId: "model-1", credentialTeamId: "team-1", credentialTeamAccessBinding: "binding-1",
};

function agentHarness(session) {
  const queries = [];
  const scopes = [];
  const { loadActingAgent } = loadModule("src/lib/ai/tools/helpers.ts", {
    "@prisma/client": { Prisma: {} },
    "@/lib/prisma": { default: {
      chatSession: { findFirst: async (query) => { queries.push(query); return session; } },
      agent: { findFirst: unexpectedCall },
    } },
    "@/lib/mcp/agents": {},
    "@/lib/auth/agentTeamScope": {
      resolveAgentTeamScope: async (userId, agent) => {
        scopes.push([userId, agent.credentialTeamId, agent.credentialTeamAccessBinding]);
        return { teamId: agent.credentialTeamId, accessBinding: agent.credentialTeamAccessBinding };
      },
    },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/constants/constants": { PriorityConstants: [], EstimateConstants: [] },
    "@/utils/controllers/activities/CreatePriorityActivity": { default: unexpectedCall },
    "@/utils/controllers/activities/createEstimateActivity": { default: unexpectedCall },
    "@/lib/mcp/tasks/mappers": {},
    "@/lib/agents/publicAgent": {},
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: unexpectedCall },
    "@/lib/mcp/attachments/constants": {},
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {},
  });
  return { loadActingAgent, queries, scopes };
}

test("the acting agent loads with its session in one joined read", async () => {
  const h = agentHarness({ agentId: "agent-1", agent: nativeAgent });
  assert.deepEqual(await h.loadActingAgent("session-1", 42), {
    id: "agent-1", displayName: "Helper", prompt: "Be brief", modelOptionId: "model-1",
    teamScope: { teamId: "team-1", accessBinding: "binding-1" },
  });
  assert.equal(h.queries.length, 1);
  assert.equal(h.queries[0].relationLoadStrategy, "join");
  assert.deepEqual(h.queries[0].where, { id: "session-1", userId: 42 });
  assert.deepEqual(h.scopes, [[42, "team-1", "binding-1"]]);
});

test("a missing session or a session without an agent has no acting agent", async () => {
  for (const session of [null, { agentId: null, agent: null }]) {
    assert.equal(await agentHarness(session).loadActingAgent("session-1", 42), null);
  }
  const h = agentHarness(null);
  assert.equal(await h.loadActingAgent(undefined, 42), null);
  assert.equal(h.queries.length, 0);
});

for (const [name, agent] of [
  ["missing", null],
  ["foreign", { ...nativeAgent, userId: 43 }],
  ["external", { ...nativeAgent, runtimeType: "EXTERNAL" }],
  ["revoked", { ...nativeAgent, revokedAt: new Date(0) }],
]) {
  test(`a ${name} agent is refused before its team scope is resolved`, async () => {
    const h = agentHarness({ agentId: "agent-1", agent });
    await assert.rejects(h.loadActingAgent("session-1", 42), { message: "Agent not found or access denied" });
    assert.deepEqual(h.scopes, []);
  });
}

function draftHarness({ mentionError = null, task = { userId: 9 }, user = { id: 42, email: "user@example.invalid" } } = {}) {
  const g = gate();
  const comments = [];
  const { createDraftTool } = loadModule("src/lib/ai/tools/draft.ts", {
    ai: { tool: (definition) => definition },
    "./schemas": { inlineAgentImageFields: () => ({}) },
    "@/lib/prisma": { default: {
      task: { findUnique: g.wait("task", task) },
      user: { findUnique: g.wait("user", user) },
    } },
    "@/lib/agents/writingEnforcement": { enforceAgentWriting: async () => {} },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (text) => text },
    "@/utils/helperFunctions/toStoredHtml": {},
    "@/utils/controllers/comments/linkifyTicketRefs": { linkifyTicketRefs: async (text) => text },
    "@/utils/helperFunctions/multiPages/multipages.functions": { extractTipTapContent: () => ({ mentions: ["5"] }) },
    "@/utils/controllers/comments/createCommentService": {
      createCommentService: async (input) => { comments.push(input); return { id: 77 }; },
    },
    "@/utils/controllers/urls/extractUrlsFromContent": { persistUrlsForComment: async () => {} },
    "@/lib/realtime/server": { broadcastTaskComment: async () => {} },
    "@/utils/controllers/tasks/single": {},
    "@/lib/ai/chatStream/prompt": { COMMENT_TASK_LINK_RULE: "" },
    "@/lib/ai/tools/constants": { TOOL_TASK_ID_DESCRIPTION: "Task ID" },
    "@/lib/ai/tools/execution": { withToolErrors: (execute) => execute },
    "@/lib/ai/tools/helpers": {
      sanitizeForJson: (value) => value,
      userHasProjectAccess: () => true,
      validateMentionUserIds: g.wait("mentions", mentionError),
      findDraftWithAccess: async () => ({
        id: 1, userId: 42, taskId: 7, type: "Comment", content: "Hi",
        task: { projectId: 15, ticketNumber: "TASK-7", project: {} },
      }),
    },
  });
  const { execute } = createDraftTool({ user: { id: 42 }, sendStatus() {} }).hypertask_draft;
  return { ...g, comments, publish: () => execute({ action: "publish", draft_id: 1 }) };
}

test("publishing a comment draft starts its three lookups together", async () => {
  const h = draftHarness();
  const pending = h.publish();
  const started = await h.settle(3);
  h.open();
  assert.deepEqual(started, ["mentions", "task", "user"]);
  assert.deepEqual(await pending, { success: true, message: "Draft published — comment added to TASK-7" });
  assert.equal(h.comments.length, 1);
  assert.equal(h.comments[0].ownerId, 9);
  assert.equal(h.comments[0].currentUser.id, 42);
});

for (const [error, options] of [
  ["Not a member", { mentionError: "Not a member", task: null, user: null }],
  ["Task not found", { task: null, user: null }],
  ["User not found", { user: null }],
]) {
  test(`publishing a comment draft reports "${error}" first and writes nothing`, async () => {
    const h = draftHarness(options);
    h.open();
    assert.deepEqual(await h.publish(), { success: false, error });
    assert.deepEqual(h.comments, []);
  });
}

const group = (sectionId, section, count) => ({ sectionId, section, _count: { _all: count } });

function sectionHarness({ section = { id: 3, section_title: "Doing" }, groups = [], access = true } = {}) {
  const g = gate();
  const deleted = [];
  const readSection = g.wait("section", section);
  const { createSectionTool } = loadModule("src/lib/ai/tools/section.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/mcp/sections/services": {
      deleteSection: async (input) => { deleted.push(input); return { success: true, message: "Deleted", movedTaskCount: 0 }; },
    },
    "@/lib/prisma": { default: {
      section: { findFirst: async (query) => query.where.id?.not ? { id: 4, section_title: "Done" } : readSection() },
      task: { groupBy: g.wait("tasks", groups) },
    } },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/lib/ai/bulkConfirmation": { requireCrossMessageConfirmation: async () => "preview" },
    "@/lib/ai/tools/execution": { withToolErrors: (execute) => execute },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value, assertAccessibleProject: async () => access },
  });
  const { execute } = createSectionTool({
    user: { id: 42 }, actingAgentId: null, sendStatus() {}, confirmationSessionId: "chat-1", bulkPreviewsIssued: new Set(),
  }).hypertask_section;
  return { ...g, deleted, remove: () => execute({ action: "delete", project_id: 15, section_id: 3 }) };
}

test("deleting a section overlaps its lookup and count, matching tasks by id or title once", async () => {
  const h = sectionHarness({
    groups: [group(3, "Doing", 2), group(3, "Old title", 3), group(null, "Doing", 4), group(4, "Done", 50), group(null, "Other", 60)],
  });
  const pending = h.remove();
  const started = await h.settle(2);
  h.open();
  assert.deepEqual(started, ["section", "tasks"]);
  const result = await pending;
  assert.equal(result.confirmation_required, true);
  assert.equal(result.task_count, 9);
  assert.deepEqual(h.deleted, []);
});

test("deleting a section without matching tasks needs no confirmation", async () => {
  const h = sectionHarness({ groups: [group(4, "Done", 50)] });
  h.open();
  assert.equal((await h.remove()).success, true);
  assert.equal(h.deleted.length, 1);
});

test("a missing section is refused even when the board has tasks", async () => {
  const h = sectionHarness({ section: null, groups: [group(3, "Doing", 2)] });
  h.open();
  assert.deepEqual(await h.remove(), { success: false, error: "Section not found or access denied" });
  assert.deepEqual(h.deleted, []);
});

test("an inaccessible board is refused even when overlapped reads run", async () => {
  const h = sectionHarness({ access: false });
  h.open();
  assert.deepEqual(await h.remove(), { success: false, error: "Project not found or access denied" });
  assert.deepEqual(h.deleted, []);
});
