const assert = require("node:assert/strict");
const { test } = require("node:test");
const { NextRequest } = require("next/server");
const { stubFlags } = require("./helpers/flags.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const author = 6;
const otherMember = 42;
const hyperAi = 332;
const commentId = 9;
const taskId = 91;
const flagKey = "htpr-11112-comment-delete-ownership";
const refusalMessage = "You can only delete your own comments";
const teamScope = { teamId: "team-a", accessBinding: "owner:account-a:0" };

function fixture({ creatorId = author, viewer = otherMember, scope = null, inTeam = true, failAt, flag = true } = {}) {
  const attempted = [];
  const committed = [];
  const broadcasts = [];
  const task = { id: taskId, projectId: 15, project: { ownerId: viewer, members: [] } };
  const comment = { id: commentId, taskId, creatorId, activity: null, task };
  const write = (name) => async () => {
    attempted.push(name);
    if (name === failAt) throw new Error(`${name} failed`);
    return { count: 1 };
  };
  const tx = {
    $queryRaw: async () => [],
    comment: { findUnique: async () => comment, findFirst: async () => (inTeam ? comment : null), deleteMany: write("comment") },
    notification: { updateMany: write("notification") },
    attachment: { deleteMany: write("attachment") },
    task: { update: write("task") },
  };
  const prisma = {
    comment: { findUnique: async () => comment, findFirst: async () => comment },
    $transaction: async (run) => {
      const result = await run(tx);
      committed.push(...attempted);
      return result;
    },
  };
  const stubs = {
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": { HTPR_11112_COMMENT_DELETE_OWNERSHIP_FLAG: flagKey, ...stubFlags({ [flagKey]: flag }) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: viewer }) },
    "@/lib/realtime/server": { broadcastTaskComment: async (id) => { broadcasts.push(id); } },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}), getProjectWhere: () => ({}) },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { deleteCommentInTurbopuffer: async () => { attempted.push("search"); } },
  };

  const viaService = async () => loadModule("src/utils/controllers/comments/deleteCommentService.ts", stubs)
    .deleteCommentService({ commentId, actor: { userId: viewer, teamScope: scope } });

  async function viaRoute() {
    const handler = loadModule("src/pages/api/comments/deleteCommentById.ts", stubs).default;
    const res = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ method: "POST", headers: {}, body: { id: commentId } }, res);
    return { status: res.statusCode, body: res.body };
  }

  async function viaMcp() {
    const unused = [
      "@/lib/agents/publicAgent", "@/lib/agents/writingEnforcement", "@/lib/media/inlineAgentImages.server",
      "@/lib/mcp/agents", "@/lib/mcp/comments/contentPresence", "@/lib/mcp/comments/visibleReactionAgents",
      "@/lib/mcp/normalizeBlockHtml", "@/lib/mcp/tasks/services", "@/lib/mcp/tasks/validators",
      "@/utils/controllers/comments/processMentions", "@/utils/controllers/comments/resolveMentionInputs",
      "@/utils/controllers/comments/updateCommentService", "@/utils/controllers/urls/extractUrlsFromContent",
      "@/utils/helperFunctions/markdownToHtml", "@/utils/helperFunctions/multiPages", "@/utils/helperFunctions/sanitizeRichHtml",
    ];
    const { DELETE } = loadModule("src/lib/mcp/operations/comments/[comment_id]/operation.ts", {
      ...Object.fromEntries(unused.map((specifier) => [specifier, {}])),
      ...stubs,
      "@/lib/agents/writing": { AgentWritingError: class extends Error {}, agentWritingDetails: () => [] },
      "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
      "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
      "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
      "@/lib/mcp/routeWrapper": {
        wrapMcpRoute: (run) => run, checkMcpRouteRateLimit: async () => null,
        validateMcpRouteAuth: async () => ({ user: { id: viewer }, agentId: null, teamScope: scope }),
      },
      "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true },
    });
    const request = new NextRequest(`http://localhost/api/mcp/comments/${commentId}`, { method: "DELETE" });
    const response = await DELETE(request, { params: Promise.resolve({ comment_id: String(commentId) }) });
    return { status: response.status, body: await response.json() };
  }

  async function viaAiTool() {
    const { createDeleteCommentTool } = loadModule("src/lib/ai/tools/deleteComment.ts", {
      ...stubs,
      ai: { tool: (definition) => definition },
      "@/lib/ai/tools/execution": { withToolErrors: (run) => (input) => run(input).catch((error) => ({ success: false, error: error.message })) },
      "@/lib/ai/tools/helpers": { userHasProjectAccess: () => true, sanitizeForJson: (value) => value },
    });
    const tools = createDeleteCommentTool({ sendStatus: () => {}, user: { id: viewer }, actingAgentId: null, teamScope: scope });
    return tools.hypertask_delete_comment.execute({ comment_id: commentId });
  }

  return { attempted, committed, broadcasts, viaService, viaRoute, viaMcp, viaAiTool };
}

const everyWrite = ["notification", "attachment", "comment", "task"];

test("a board member cannot delete another member's comment through the service or deleteCommentById", async () => {
  const f = fixture();
  await assert.rejects(f.viaService(), (error) => error.refusal.status === 403 && error.message === refusalMessage);
  assert.deepEqual(await f.viaRoute(), { status: 403, body: { message: refusalMessage } });
  assert.deepEqual(f.attempted, []);
  assert.deepEqual(f.broadcasts, []);
});

test("the MCP operation and the AI tool refuse another member's comment", async () => {
  const f = fixture();
  const { status, body } = await f.viaMcp();
  assert.equal(status, 403);
  assert.equal(body.message, refusalMessage);
  assert.deepEqual(await f.viaAiTool(), { success: false, error: refusalMessage });
  assert.deepEqual(f.attempted, []);
  assert.deepEqual(f.broadcasts, []);
});

test("with the flag off only the web route returns to its earlier behavior", async () => {
  const web = fixture({ flag: false });
  assert.equal((await web.viaRoute()).status, 200);
  assert.deepEqual(web.committed, everyWrite);
  for (const caller of ["viaMcp", "viaAiTool"]) {
    const f = fixture({ flag: false });
    const result = await f[caller]();
    assert.equal((result.body ?? result).success, false, caller);
    assert.deepEqual(f.attempted, [], caller);
  }
});

test("a comment without an author cannot be deleted", async () => {
  const f = fixture({ creatorId: null });
  assert.equal((await f.viaRoute()).status, 403);
  assert.deepEqual(f.attempted, []);
});

for (const [name, options] of [
  ["their own comment", { creatorId: otherMember }],
  ["a HyperAI comment", { creatorId: hyperAi }],
]) {
  test(`a board member can delete ${name} through every caller`, async () => {
    for (const caller of ["viaRoute", "viaMcp", "viaAiTool"]) {
      const f = fixture(options);
      const result = await f[caller]();
      assert.ok(result.status === 200 || result.success === true, caller);
      assert.deepEqual(f.committed, everyWrite, caller);
      assert.deepEqual(f.attempted, [...everyWrite, "search"], caller);
      assert.deepEqual(f.broadcasts, [taskId], caller);
    }
  });
}

test("a failed comment delete commits nothing and keeps the comment searchable", async () => {
  const f = fixture({ creatorId: otherMember, failAt: "comment" });
  await assert.rejects(f.viaService(), /comment failed/);
  assert.deepEqual(f.attempted, ["notification", "attachment", "comment"]);
  assert.deepEqual(f.committed, []);
});

test("a team-bound actor cannot learn about or delete a comment outside the team", async () => {
  const f = fixture({ scope: teamScope, inTeam: false });
  await assert.rejects(f.viaService(), (error) => error.refusal.status === 404);
  assert.deepEqual(f.attempted, []);
});

test("the delete shortcut opens the dialog only for a comment the viewer may delete", (t) => {
  const previousDocument = global.document;
  const activeElement = { tagName: "BODY", className: "", closest: () => null };
  global.document = { activeElement, querySelector: () => null, getElementById: () => null };
  t.after(() => { global.document = previousDocument; });
  const { createTaskDetailKeyboard } = loadModule("src/app/detail/[...slug]/taskDetailKeyboard.ts", {
    "@/lib/snippets": { requestCommentSnippetPicker: () => {} },
    "./taskDetailEditingKeymap": { taskDetailEditingKeymap: () => [] },
    "./taskDetailNavigationKeymap": { taskDetailNavigationKeymap: () => [] },
  });
  const opened = (creatorId, idToDelete = commentId) => {
    const calls = [];
    createTaskDetailKeyboard({
      currentTask: { id: taskId, projectId: 15 }, currentUser: { id: otherMember },
      comments: [{ id: String(commentId), creatorId }], idToDelete,
      activeModals: [], controller: {},
      setShowCommentDeleteModal: (value) => calls.push(value),
    }).handleKeyDown({ key: "#", keyCode: 51, ctrlKey: true, shiftKey: true });
    return calls;
  };
  assert.deepEqual(opened(author), []);
  assert.deepEqual(opened(otherMember), [true]);
  assert.deepEqual(opened(hyperAi), [true]);
  assert.deepEqual(opened(otherMember, null), []);
});

test("the command palette offers Delete comment only for a comment the viewer may delete", () => {
  const { getCommentCommands } = loadModule("src/components/Modals/commands/HTC/taskCommands.ts");
  const offersDelete = (isCurrentUserCreator, creatorId) => getCommentCommands({
    commentOptions: { isApple: false, isCurrentUserCreator, isPinned: false, isStarred: false, creatorId },
  }).commandLists.some((command) => command.key === "deletemessage");
  assert.equal(offersDelete(false, author), false);
  assert.equal(offersDelete(true, otherMember), true);
  assert.equal(offersDelete(false, hyperAi), true);
});
