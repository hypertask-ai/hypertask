const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = async () => {};
const agentId = "agent-1";

class AgentWritingError extends Error {
  constructor(field, reason) {
    super(reason);
    this.field = field;
  }
}

function harness({ wholeCheck, policy }) {
  const calls = { findFirst: [], wholeCheck: [], policy: [], enforce: [], fanout: [] };
  const task = { id: 42, projectId: 15, userId: 6 };
  const prisma = {
    task: { findFirst: async (args) => { calls.findFirst.push(args); return task; } },
    comment: { findFirst: async () => null },
  };
  const { createCommentService } = loadModule("src/utils/controllers/comments/createCommentService.ts", {
    "@/lib/agents/writing": { AgentWritingError },
    "@/lib/agents/writingEnforcement": {
      peopleCommentWholeCheckEnabled: (userId) => { calls.wholeCheck.push(userId); return wholeCheck(); },
      agentWritingPolicyEnabled: (userId) => { calls.policy.push(userId); return policy(); },
      enforceAgentWriting: async (...args) => { calls.enforce.push(args); },
    },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/notifications/IdsToSendNotificationsTo": { default: noop },
    "@/lib/realtime/server": { broadcastBoardChange: noop, broadcastInboxChange: noop, broadcastTaskComment: noop },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { checkRemindersAndCreateNotifications: noop },
    "@/utils/controllers/notifications/agentActionRecipients": { includeSenderInRecipients: () => false, shouldNotifyTaskOwnerForComment: () => false },
    "@/lib/queues/generateSummary": { default: noop },
    "@/utils/controllers/tasks/single": { updateTaskSingle: noop },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { upsertCommentToTurbopuffer: noop },
    "@/utils/controllers/comments/processMentions": { getMentionedUserIdsFromCommentText: () => [], getMentionedAgentIdsFromCommentText: () => [], processMentionsFromCommentText: noop },
    "@/utils/controllers/comments/extractTaskReferences": { extractTaskReferencesFromCommentText: () => [] },
    "@/utils/controllers/tasks/addRelatedTasks": { addRelatedTasks: noop },
    "@/utils/controllers/FCM": { sendDataOnlyFcm: noop },
    "@/utils/controllers/notifications/shouldNotify": { shouldNotify: async () => false },
    "@/utils/controllers/notifications/sendNotification": { sendEmailNotification: noop },
    "@/utils/controllers/comments/scheduleCommentSummary": { default: noop },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/lib/ai/hyperAiConfirmation": { recordHyperAiCommentOrigin: noop },
    "@/lib/agentWebhooks/outbox": { persistAgentRunTriggerWebhooks: noop, persistAgentTaskRunPromptWebhooks: noop, persistAgentWebhookEvent: noop, persistAgentWebhookEvents: noop, publishAgentWebhookDeliveries: noop },
    "@/lib/mcp/webhooks/outbox": { persistBoardWebhookEvents: noop, publishBoardWebhookDeliveries: noop },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 1 } },
    "@/lib/mcp/normalizeBlockHtml": { normalizeBlockHtml: (text) => text },
    "@/utils/controllers/comments/agentInvocationCorrelation": { buildAgentInvocationSelector: () => null, claimPendingAgentInvocation: noop, DirectReplyAlreadyHandledError: class extends Error {} },
    "@/utils/controllers/comments/inboundEmailReceipt": { claimInboundEmailProcessing: noop, completeInboundEmailProcessing: noop, findInboundEmailReceipt: async () => null, recordInboundEmailComment: noop, releaseInboundEmailProcessing: noop, requireInboundEmailComment: () => null },
    "@/lib/agentRuns/persistence": { persistAgentRunActivity: noop, persistAgentRunSelection: noop },
    "@/lib/agentRuns/model": { AgentRunActivityInProgressError: class extends Error {}, serializeAgentRun: (run) => run },
    "./persistComment": { persistComment: async () => ({}) },
    "./commentFanout": { fanOutCommentNotifications: async (context) => { calls.fanout.push(context); return { id: 8 }; } },
    "./commentNotifications": { createNotificationForComment: noop },
  });
  return { calls, createCommentService };
}

const input = { text: "Saved.", creatorId: 6, taskId: 42, ownerId: 6, currentUser: { id: 6 } };
const runReply = { ...input, agentId, agentRunActivity: { id: "activity-1", agentId, context: { taskId: 42 } } };
const on = async () => true;
const off = async () => false;

test("the comment task lookup omits description blobs", async () => {
  const { calls, createCommentService } = harness({ wholeCheck: on, policy: on });
  assert.deepEqual(await createCommentService(input), { id: 8 });
  assert.equal(calls.findFirst.length, 1);
  assert.deepEqual(calls.findFirst[0].omit, { description: true, descriptionJson: true });
  assert.deepEqual([calls.wholeCheck, calls.policy, calls.enforce], [[], [], []]);
});

test("a run reply starts both writing checks before either resolves", async () => {
  const whole = Promise.withResolvers();
  const policy = Promise.withResolvers();
  const { calls, createCommentService } = harness({ wholeCheck: () => whole.promise, policy: () => policy.promise });
  const pending = createCommentService(runReply);
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([calls.wholeCheck, calls.policy], [[6], [6]]);
    assert.equal(calls.enforce.length, 0);
    assert.equal(calls.fanout.length, 0);
  } finally {
    whole.resolve(true);
    policy.resolve(true);
    await pending;
  }
  assert.equal(calls.enforce.length, 1);
});

test("an untyped note without a run activity is refused without the whole check", async () => {
  const { calls, createCommentService } = harness({ wholeCheck: on, policy: on });
  await assert.rejects(
    createCommentService({ ...input, agentId }),
    (error) => error instanceof AgentWritingError && error.field === "kind",
  );
  assert.deepEqual([calls.wholeCheck, calls.policy, calls.enforce], [[], [6], []]);
  assert.equal(calls.fanout.length, 0);
});

test("a run reply skips enforcement when the whole check is off", async () => {
  const { calls, createCommentService } = harness({ wholeCheck: off, policy: on });
  assert.deepEqual(await createCommentService(runReply), { id: 8 });
  assert.equal(calls.enforce.length, 0);
  assert.equal(calls.fanout.length, 1);
});

test("an untyped run reply is enforced when both checks are on", async () => {
  const { calls, createCommentService } = harness({ wholeCheck: on, policy: on });
  assert.deepEqual(await createCommentService(runReply), { id: 8 });
  assert.deepEqual(calls.enforce, [[6, agentId, { text: "Saved." }]]);
  assert.equal(calls.fanout.length, 1);
});

test("selection and replay comments skip both writing checks", async () => {
  const selection = { context: { taskId: 42 }, selectedById: 6, activityId: "activity-1" };
  for (const extra of [{ agentRunSelection: selection }, { agentRunReplayComment: { activityId: "activity-1" } }]) {
    const { calls, createCommentService } = harness({ wholeCheck: on, policy: on });
    await createCommentService({ ...input, agentId, ...extra });
    assert.deepEqual([calls.wholeCheck, calls.policy, calls.enforce], [[], [], []]);
  }
});
