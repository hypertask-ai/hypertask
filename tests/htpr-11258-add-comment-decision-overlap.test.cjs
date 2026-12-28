const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));
const missing = { success: false, error: "Task not found or access denied" };

function harness({ results = {}, gate, gated = [] } = {}) {
  const events = [];
  const step = (name, value) => async () => {
    events.push(name);
    if (gated.includes(name)) await gate.promise;
    const result = name in results ? results[name] : value;
    if (result instanceof Error) throw result;
    return result;
  };
  const same = (value) => value;
  const stubs = {
    ai: { tool: same },
    "@prisma/client": { DecisionRequestStatus: { Pending: "Pending" } },
    "./schemas": { inlineAgentImageFields: () => ({}) },
    "@/app/api/ai/chat/stream/bulkTools": {
      resolveBulkTaskTargets: ({ task_id }) => [{ task_id }],
      buildBulkOperationKey: () => "comment",
      bulkOperationSubjectKeys: () => [],
    },
    "@/lib/ai/bulkConfirmation": { requireCrossMessageConfirmation: async () => "preview" },
    "@/lib/prisma": { default: {
      user: { findUnique: step("user", { id: 6 }) },
      task: { findUnique: step("owner", { id: 42, title: "Ticket", userId: 7, projectId: 15, uniqueIndex: 5 }) },
      comment: { findUnique: async () => null },
      decisionRequest: {
        create: step("create", { id: 3 }),
        update: step("update", { id: 3, taskId: 42, status: "Pending", commentId: 9 }),
      },
    } },
    "@/lib/mcp/boards/links": { buildMcpTaskUrl: (board, index) => `ticket:${board}/${index}` },
    "@/lib/mcp/tasks/resolveTask": {
      validateTaskIdentifier: () => ({ valid: true }), findTaskByIdentifier: step("task", { id: 42 }),
    },
    "@/lib/mcp/operations/comments/agentLog": {},
    "@/lib/agents/writingEnforcement": { enforceAgentWriting: step("writing") },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (text) => text },
    "@/lib/realtime/server": { broadcastTaskComment: () => {} },
    "@/lib/ai/chatStream/prompt": { COMMENT_TASK_LINK_RULE: "" },
    "@/lib/ai/chatStream/errors": { errorMessage: (error) => error.message },
    "@/lib/ai/tools/constants": { TOOL_TASK_ID_DESCRIPTION: "", MAX_BULK_TOOL_TARGETS: 50, bulkTaskTargetCount: () => 1 },
    "@/lib/ai/tools/execution": { withToolErrors: same, resolveTaskForTool: step("task", { task: { id: 42 } }) },
    "@/lib/ai/tools/helpers": { sanitizeForJson: same, commentInclude: () => ({}) },
    "@/utils/controllers/comments/processMentions": { resolveTextMentions: async (text) => text },
    "@/utils/controllers/comments/linkifyTicketRefs": { linkifyTicketRefs: async (text) => text },
    "@/utils/controllers/comments/createCommentService": { createCommentService: step("comment", { id: 9 }) },
    "@/utils/controllers/urls/extractUrlsFromContent": { persistUrlsForComment: async () => {} },
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: same },
    "@/utils/helperFunctions/escapeHtml": { escapeHtml: same },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: same },
  };
  const context = { sendStatus: () => {}, user: { id: 6 }, actingAgentId: null, bulkPreviewsIssued: new Set() };
  const load = (file, factory) => loadModule(`src/lib/ai/tools/${file}.ts`, stubs)[factory](context);
  return {
    events,
    comment: (input) => load("addComment", "createAddCommentTool").hypertask_add_comment.execute({ task_id: 42, text: "Hi", ...input }),
    decide: () => load("decisionRequest", "createDecisionRequestTool").hypertask_decision_request
      .execute({ task_id: 42, question: "Ship?", options: ["Yes", "No"] }),
  };
}

test("a comment starts the ticket and user reads together and then posts", async () => {
  const gate = Promise.withResolvers();
  const h = harness({ gate, gated: ["task", "user"] });
  const pending = h.comment();
  await settle();
  assert.deepEqual(h.events, ["task", "user"]);
  gate.resolve();
  const result = await pending;
  assert.equal(result.success, true);
  assert.deepEqual(result.comment, { id: 9, text: "Hi" });
});

test("a bulk preview still returns when the user read rejects", async () => {
  const h = harness({ results: { user: new Error("user read failed") } });
  const result = await h.comment({ confirmed: false });
  assert.equal(result.confirmation_required, true);
  assert.deepEqual(result.affected, [{ task_id: 42, title: "Ticket", url: "ticket:15/5" }]);
  await assert.rejects(harness({ results: { user: new Error("user read failed") } }).comment(), /user read failed/);
});

for (const [gated, started] of [[["task", "user"], ["task", "user"]], [["owner", "writing"], ["task", "user", "owner", "writing"]]]) {
  test(`a decision starts ${gated.join(" and ")} together and then saves`, async () => {
    const gate = Promise.withResolvers();
    const h = harness({ gate, gated });
    const pending = h.decide();
    await settle();
    assert.deepEqual(h.events, started);
    gate.resolve();
    assert.equal((await pending).comment_id, 9);
    assert.deepEqual(h.events, ["task", "user", "owner", "writing", "create", "comment", "update"]);
  });
}

test("a decision keeps its error order and writes nothing when refused", async () => {
  const failed = new Error("writing refused");
  for (const results of [{ task: null, user: failed }, { owner: null, writing: failed }, { user: null, writing: failed }]) {
    const h = harness({ results });
    assert.deepEqual(await h.decide(), missing);
    assert.equal(h.events.includes("create"), false);
  }
  const h = harness({ results: { writing: failed } });
  await assert.rejects(h.decide(), /writing refused/);
  assert.equal(h.events.includes("create"), false);
});
