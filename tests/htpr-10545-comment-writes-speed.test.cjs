const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = async () => {};
const overlap = () => {
  let count = 0;
  let release;
  let timer;
  const gate = new Promise((resolve, reject) => {
    release = resolve;
    timer = setTimeout(() => reject(new Error("calls ran sequentially")), 300);
  });
  return () => {
    if (++count === 2) { clearTimeout(timer); release(); }
    return gate;
  };
};

test("addReaction joins reaction create and overlaps notify with webhook publish", async () => {
  const calls = {};
  const gate = overlap();
  const reaction = {
    id: 1, commentId: 10, taskId: 20, emoji: "x", unified: "x", userId: 1, user: { displayName: "Ada" },
    comment: { id: 10, creatorId: 2, text: "hi", taskTitle: "Task" }, task: { projectId: 15, uniqueIndex: "u" },
  };
  const tx = { reaction: { findMany: async () => [], create: async (args) => { calls.create = args; return reaction; } } };
  const prisma = { comment: { findFirst: async () => ({ id: 10 }) }, $transaction: async (fn) => fn(tx),
    subscribedDevices: { findMany: async () => { await gate(); return []; } } };
  const { default: handler } = loadModule("src/pages/api/comments/addReaction.ts", {
    "@/lib/auth/agentScope": { withAgentScopeRequest: (req, fn) => fn() },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/FCM": { sendDataNewCommentFCM: noop },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: async () => null },
    "@/lib/realtime/server": { broadcastTaskComment: noop },
    "@/utils/controllers/comments/readReceipts": { omitCommentSeen: (c) => c },
    "@/lib/agentWebhooks/commentReaction": { persistCommentReactionWebhook: async () => "", prepareCommentReactionWebhook: async () => null },
    "@/lib/agentWebhooks/outbox": { publishAgentWebhookDeliveries: async () => { await gate(); } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 1, agentId: null, teamScope: null }) },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTaskContent: async () => true },
    "@/lib/mcp/comments/reactionLock": { lockCommentReactions: noop },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
  });
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ method: "POST", headers: {}, body: { taskId: 20, commentId: 10, emoji: "x", unified: "x" } }, res);
  assert.equal(calls.create.relationLoadStrategy, "join");
});

test("updateCommentService joins comment reads and overlaps summary with mentions", async () => {
  const calls = {}, gate = overlap();
  const comment = { id: 10, taskId: 20, text: "old", task: { projectId: 15, userId: 7 } };
  const prisma = {
    comment: { findFirst: async (args) => { calls.findFirst = args; return comment; } },
    $transaction: async (fn) => fn({ comment: {
      updateMany: async () => ({ count: 1 }),
      update: async (args) => { calls.update = args; return { id: 10, taskId: 20, task: comment.task }; },
    } }),
  };
  const { updateCommentService } = loadModule("src/utils/controllers/comments/updateCommentService.ts", {
    "@/lib/agents/writingEnforcement": { enforceAgentWriting: noop },
    "@/lib/storage/verifyTaskAttachmentLinks": { verifyTaskAttachmentLinks: async () => new Map() },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { upsertCommentToTurbopuffer: () => { calls.turbopuffer = true; } },
    "@/utils/controllers/queues/generateSummary": { default: () => { calls.taskSummary = true; } },
    "@/utils/controllers/comments/scheduleCommentSummary": { default: async () => { await gate(); } },
    "./processMentions": { processMentionsFromCommentText: async () => { await gate(); } },
    "./readReceipts": { omitCommentSeen: (c) => c },
    "@/lib/ai/hyperAiConfirmation": { invalidateHyperAiCommentOrigin: noop },
    "@/lib/agents/publicAgent": { publicAgentSelect: {} },
    "@/lib/mcp/normalizeBlockHtml": { normalizeBlockHtml: (t) => t },
  });
  await updateCommentService({ commentId: 10, text: "new", userId: 1 });
  for (const name of ["findFirst", "update"]) assert.equal(calls[name].relationLoadStrategy, "join");
  assert.equal(calls.turbopuffer, true);
  assert.equal(calls.taskSummary, true);
});

test("fanOutCommentNotifications overlaps agent and board webhook publishing", async () => {
  const { fanOutCommentNotifications } = loadModule("src/utils/controllers/comments/commentFanout.ts", {
    "./commentNotifications": { resolveCommentRecipientUserIds: async () => [], createNotificationForComment: async () => [], processTaskReferencesFromCommentText: noop },
    "./prepareCommentNotifications": { prepareCommentNotifications: noop },
    "./deliverCommentNotifications": { deliverCommentNotifications: async () => null },
  });
  const run = async (extra) => {
    const gate = overlap();
    return fanOutCommentNotifications({
      ...extra,
      transactionResult: { comment: { id: 10, text: "hi", createdAt: new Date(0) }, webhookDeliveryIds: ["w1"], boardWebhookDeliveryIds: ["b1"], resolvedDirectReplyUserId: null, inboundCompleted: false, inboundProcessingStartedAt: null },
      task: { projectId: 15, userId: 7 }, creatorId: 1, creatorIdNum: 1, taskId: 20, ownerId: 7,
      currentUser: { id: 1 }, agentId: null, accessUserId: 1, processTaskReferences: false,
      dependencies: {
        publishAgentWebhookDeliveries: async () => { await gate(); },
        publishBoardWebhookDeliveries: async () => { await gate(); },
        prisma: { drafts: { deleteMany: noop }, user: { findFirst: async () => ({ id: 1 }) } },
        AgentRunActivityInProgressError: class extends Error {},
        getMentionedUserIdsFromCommentText: () => [],
        processMentionsFromCommentText: noop,
        idsToSendNotificationsTo: async () => [],
        releaseInboundEmailProcessing: noop,
      },
    });
  };
  assert.equal((await run({})).id, 10);
  assert.equal((await run({ agentRunReplayComment: { activityId: "a1", notificationsCompletedAt: new Date() } })).id, 10);
});
