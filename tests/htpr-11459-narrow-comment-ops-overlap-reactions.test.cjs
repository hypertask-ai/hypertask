const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const [viewer, commentId, taskId, projectId] = [6, 44, 91, 15];
const flush = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const narrowTask = {
  select: {
    id: true,
    projectId: true,
    project: {
      select: {
        ownerId: true,
        members: { where: { userId: viewer }, select: { userId: true }, take: 1 },
      },
    },
  },
};

function commentOperation() {
  const queries = [];
  const started = [];
  const deleted = [];
  const gates = { urls: deferred(), comment: deferred(), agents: deferred() };
  const project = { ownerId: 1, members: [{ userId: viewer }] };
  const comment = { id: commentId, creatorId: viewer, text: "before", task: { id: taskId, projectId, project } };
  const findUnique = (query) => {
    queries.push(query);
    if (queries.length === 1) return Promise.resolve(comment);
    started.push("comment");
    return gates.comment.promise;
  };
  const operation = loadModule("src/lib/mcp/operations/comments/[comment_id]/operation.ts", {
    "@/lib/prisma": { default: { comment: { findUnique } } },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (run) => run,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: viewer }, agentId: null, teamScope: null }),
    },
    "@/lib/agents/writing": { AgentWritingError: class extends Error {}, agentWritingDetails: () => [] },
    "@/lib/agents/writingEnforcement": { enforceAgentWriting: async () => {} },
    "@/lib/agents/publicAgent": { resolvePublicAgentDisplayName: ({ storedDisplayName }) => storedDisplayName },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (text) => text },
    "@/lib/mcp/agents": { mapVisibleMcpAgent: (agent) => agent, mcpVisibleAgentSelect: () => ({ id: true }) },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/comments/contentPresence": { hasVisibleContent: () => true },
    "@/lib/mcp/comments/visibleReactionAgents": {
      loadVisibleReactionAgents: (...args) => {
        started.push("agents");
        assert.deepEqual(args, [["editor"], viewer, projectId]);
        return gates.agents.promise;
      },
    },
    "@/lib/mcp/normalizeBlockHtml": { normalizeBlockHtml: (text) => text },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/mcp/tasks/services": {},
    "@/lib/mcp/tasks/validators": {},
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/realtime/server": { broadcastTaskComment: async () => {} },
    "@/utils/controllers/comments/deleteCommentService": { deleteCommentService: async (input) => { deleted.push(input); } },
    "@/utils/controllers/comments/processMentions": {},
    "@/utils/controllers/comments/resolveMentionInputs": {},
    "@/utils/controllers/comments/updateCommentService": {
      updateCommentService: async ({ text }) => ({
        id: commentId, text, creatorId: viewer,
        createdAt: new Date("2026-01-01T00:00:00.000Z"), editedAt: new Date("2026-01-02T00:00:00.000Z"),
        editedByUserId: viewer, editedByAgentId: "editor",
      }),
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({ status: "Active" }) },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTask: async () => true },
    "@/utils/controllers/urls/extractUrlsFromContent": {
      persistUrlsForComment: (...args) => {
        started.push("urls");
        assert.deepEqual(args, ["edited", taskId, commentId, "PUT", [], { userId: viewer, agentId: null, teamScope: null }]);
        return gates.urls.promise;
      },
    },
    "@/utils/helperFunctions/markdownToHtml": { formatRichTextInput: (text) => text },
    "@/utils/helperFunctions/multiPages": { extractTipTapContent: () => ({ mentions: [] }) },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (text) => text },
  });
  const call = (method) => operation[method](
    { json: async () => ({ text: "edited" }) },
    { params: Promise.resolve({ comment_id: String(commentId) }) },
  );
  return { call, queries, started, deleted, gates };
}

test("editing a comment reads only what it needs and overlaps the lookups after the write", async () => {
  const f = commentOperation();
  const pending = f.call("PATCH");
  await flush();
  assert.deepEqual([...f.started].sort(), ["agents", "comment", "urls"]);
  assert.deepEqual(f.queries[0], {
    relationLoadStrategy: "join",
    where: { id: commentId, task: { project: { status: "Active" } } },
    select: { id: true, creatorId: true, text: true, task: narrowTask },
  });
  assert.equal(f.queries[1].relationLoadStrategy, "join");
  assert.deepEqual(f.queries[1].where, f.queries[0].where);

  f.gates.urls.resolve();
  f.gates.comment.resolve({ agentDisplayName: "Author agent", agent: { id: "author" } });
  f.gates.agents.resolve(new Map([["editor", "Editor"]]));
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    comment: {
      id: commentId, text: "edited",
      createdAt: "2026-01-01T00:00:00.000Z", editedAt: "2026-01-02T00:00:00.000Z",
      editedBy: { userId: viewer, agentId: "editor", isAgent: true },
      creatorId: viewer, agent: { id: "author" }, agent_display_name: "Author agent",
    },
  });
});

test("deleting a comment reads only its owner and the caller's board membership", async () => {
  const f = commentOperation();
  const response = await f.call("DELETE");
  assert.equal(response.status, 200);
  assert.deepEqual(f.queries, [{
    relationLoadStrategy: "join",
    where: { id: commentId, task: { project: { status: "Active" } } },
    select: { id: true, creatorId: true, task: narrowTask },
  }]);
  assert.deepEqual(f.deleted, [{ commentId, actor: { userId: viewer, agentId: null, teamScope: null } }]);
});

function reactionRoute() {
  const started = [];
  const published = [];
  const pushes = [];
  const gates = { publish: deferred(), map: deferred(), notification: deferred(), devices: deferred() };
  const gated = (name) => { started.push(name); return gates[name].promise; };
  const { POST } = loadModule("src/app/api/mcp/comments/[comment_id]/reactions/route.ts", {
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/agents/scopes": {},
    "@/lib/prisma": { default: {
      $transaction: async (work) => work({}),
      subscribedDevices: { findMany: () => gated("devices") },
    } },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/mcp/tasks/resolveTask": {},
    "@/lib/mcp/comments/reactionHandler": { createCommentReactionHandler: (dependencies) => dependencies },
    "@/lib/mcp/comments/reactionLock": { lockCommentReactions: async () => {} },
    "@/lib/mcp/comments/reactionStore": { writeCommentReaction: async () => ({ wasActive: false, reaction: null, reactions: [] }) },
    "@/lib/mcp/comments/reactionResponse": { mapReactionWriteResult: () => gated("map") },
    "@/lib/mcp/comments/visibleReactionAgents": {},
    "@/lib/agentWebhooks/commentReaction": {
      prepareCommentReactionWebhook: async () => ({}),
      persistCommentReactionWebhook: async () => ["delivery-1"],
    },
    "@/lib/agentWebhooks/outbox": { publishAgentWebhookDeliveries: (ids) => { published.push(ids); return gated("publish"); } },
    "@/lib/realtime/server": { broadcastTaskComment: async () => {} },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: () => gated("notification") },
    "@/utils/controllers/FCM": { sendDataNewCommentFCM: async (push) => { pushes.push(push); } },
  });
  const target = { commentId, taskId, projectId, creatorId: 7, text: "Hello", taskUniqueIndex: 9 };
  const context = { agentId: null };
  return {
    started, published, pushes, gates,
    react: () => POST.setReaction(target, viewer, "👍", true, context),
    notify: () => POST.afterChange(target, viewer, "👍", true, { changed: true, reaction: { id: "reaction-1" }, reactions: [] }, context),
  };
}

test("a reaction overlaps webhook publishing with response mapping, and the notification with the device lookup", async () => {
  const f = reactionRoute();
  const reacting = f.react();
  await flush();
  assert.deepEqual([...f.started].sort(), ["map", "publish"]);
  assert.deepEqual(f.published, [["delivery-1"]]);
  const mapped = { changed: true, reaction: null, reactions: [] };
  f.gates.map.resolve(mapped);
  f.gates.publish.resolve();
  assert.deepEqual(await reacting, mapped);

  f.started.length = 0;
  const notifying = f.notify();
  await flush();
  assert.deepEqual([...f.started].sort(), ["devices", "notification"]);
  f.gates.devices.resolve([{ id: "phone" }]);
  await flush();
  assert.deepEqual(f.pushes, []);
  f.gates.notification.resolve();
  await notifying;
  assert.equal(f.pushes.length, 1);
  assert.deepEqual(f.pushes[0].devices, [{ id: "phone" }]);
});

test("a reaction sends no push when the comment author has no devices", async () => {
  const f = reactionRoute();
  f.gates.devices.resolve([]);
  f.gates.notification.resolve();
  await f.notify();
  assert.deepEqual(f.pushes, []);
});
