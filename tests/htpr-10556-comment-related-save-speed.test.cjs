const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = async () => {};

test("createCommentService joins its task lookup", async () => {
  let taskArgs;
  const prisma = { task: { findFirst: async (args) => { taskArgs = args; return null; } } };
  const { createCommentService } = loadModule("src/utils/controllers/comments/createCommentService.ts", {
    "@/lib/agents/writing": { AgentWritingError: class extends Error {} },
    "@/lib/agents/writingEnforcement": { agentWritingPolicyEnabled: async () => false, enforceAgentWriting: noop, peopleCommentWholeCheckEnabled: async () => false },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/notifications/IdsToSendNotificationsTo": { default: noop },
    "@/lib/realtime/server": { broadcastBoardChange: noop, broadcastInboxChange: noop, broadcastTaskComment: noop },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { checkRemindersAndCreateNotifications: noop },
    "@/utils/controllers/notifications/agentActionRecipients": { includeSenderInRecipients: () => false, shouldNotifyTaskOwnerForComment: () => false },
    "@/utils/controllers/queues/generateSummary": { default: noop },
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
    "./persistComment": { persistComment: noop },
    "./commentFanout": { fanOutCommentNotifications: noop },
    "./commentNotifications": { createNotificationForComment: noop },
  });
  await assert.rejects(
    createCommentService({ text: "hi", creatorId: 6, taskId: 42, ownerId: 6, currentUser: { id: 6 } }),
    /Task not found or access denied/,
  );
  assert.equal(taskArgs.relationLoadStrategy, "join");
});

function relationDb() {
  const calls = { current: [], existing: [], create: [], update: [] };
  let existing = null;
  const db = {
    project: { findMany: async () => [{ id: 15 }] },
    task: {
      findFirst: async (args) => {
        calls.current.push(args);
        return { id: args.where.id, parentTaskId: null, subTasks: [] };
      },
      findMany: async ({ where }) => where.OR.map(({ projectId, uniqueIndex }) => ({
        id: uniqueIndex, title: `Task ${uniqueIndex}`, projectId, uniqueIndex,
      })),
    },
    taskRelations: {
      findFirst: async (args) => { calls.existing.push(args); return existing; },
      create: async (args) => { calls.create.push(args); return { id: 9, ...args.data }; },
      update: async (args) => { calls.update.push(args); return { id: args.where.id, ...args.data }; },
    },
  };
  return { db, calls, setExisting: (value) => { existing = value; } };
}

const relationStubs = (db) => ({
  "@/lib/prisma": { default: db },
  "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  "@/lib/tasks/blockingRelationCycle": {
    isBlockingRelationType: (type) => type === "BlockedTo" || type === "BlockedBy",
    wouldCreateBlockingCycle: async () => false,
  },
});

test("addRelatedTasks joins current task, relation writes, and slims relation lookup", async () => {
  const { db, calls, setExisting } = relationDb();
  const { addRelatedTasks } = loadModule("src/utils/controllers/tasks/addRelatedTasks.ts", relationStubs(db));
  const relations = (uniqueIndex) => ({ currentTaskId: "1", relatedTasks: [{ projectId: 15, uniqueIndex, relationType: "RelatedTo" }] });

  assert.equal((await addRelatedTasks(relations(2), 1)).status, 200);
  assert.equal(calls.current[0].relationLoadStrategy, "join");
  assert.deepEqual(calls.existing[0].select, { id: true, relationType: true, sourceTaskId: true, targetTaskId: true });
  assert.equal(Object.hasOwn(calls.existing[0], "include"), false);
  assert.equal(calls.create[0].relationLoadStrategy, "join");

  setExisting({ id: 5, relationType: "RelatedTo", sourceTaskId: 2, targetTaskId: 1 });
  assert.equal((await addRelatedTasks(relations(2), 1)).status, 200);
  assert.equal(calls.update[0].relationLoadStrategy, "join");
});

test("addRelatedTasks skips the existing relation lookup on self-links", async () => {
  const { db, calls } = relationDb();
  const { addRelatedTasks } = loadModule("src/utils/controllers/tasks/addRelatedTasks.ts", relationStubs(db));
  const result = await addRelatedTasks(
    { currentTaskId: "1", relatedTasks: [{ projectId: 15, uniqueIndex: 1, relationType: "RelatedTo" }] },
    1,
  );
  assert.equal(result.status, 200);
  assert.equal(calls.existing.length, 0);
  assert.equal(calls.create.length, 0);
  assert.equal(calls.update.length, 0);
});

test("toggleSavedContent selects only id on check and joins create", async () => {
  let findArgs;
  let createArgs;
  const tx = { savedContent: {
    findFirst: async (args) => { findArgs = args; return null; },
    create: async (args) => { createArgs = args; return { id: 1, ...args.data }; },
  } };
  const { toggleSavedContent } = loadModule("src/utils/controllers/savedContent/toggleSavedContent.ts", {
    "@/lib/taskCardActions/writeLocks": { withTaskStarWriteLock: async (_id, run) => run(tx) },
    "@/utils/controllers/savedContent/helper": { includeSavedContentComment: () => ({}) },
  });
  const result = await toggleSavedContent({ userId: 6, taskId: 42, projectId: 15, commentId: 7, type: "Public" });
  assert.equal(result.status, 200);
  assert.deepEqual(findArgs.select, { id: true });
  assert.equal(createArgs.relationLoadStrategy, "join");
});
