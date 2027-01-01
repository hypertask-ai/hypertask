const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const { persistComment } = loadModule("src/utils/controllers/comments/persistComment.ts", {
  "./agentCommentFanout": { findCommentWebhookAgentIds: async () => [] },
});

function fixture(overrides = {}) {
  const calls = { taskUpdates: [], notificationCreates: [], activityUpdates: [] };
  const tx = {
    $queryRaw: async () => [{ id: 99 }],
    task: {
      findFirst: async () => ({ id: 99, ticketNumber: 11542, projectId: 15, title: "Task", updatedByUserIds: [] }),
      update: async (args) => { calls.taskUpdates.push(args); return { id: 99 }; },
    },
    comment: { create: async ({ data }) => ({ id: 501, text: data.text, createdAt: new Date(0) }) },
    reminder: { updateMany: async () => ({ count: 0 }) },
    notification: { create: async (args) => { calls.notificationCreates.push(args); return { id: 600 }; } },
    agentRunActivity: { update: async (args) => { calls.activityUpdates.push(args); return { id: args.where.id }; } },
  };
  const dependencies = {
    prisma: { $transaction: (run) => run(tx) },
    taskWriteAccessWhere: () => ({}),
    findInboundEmailReceipt: async () => null,
    recordInboundEmailComment: async () => {},
    claimPendingAgentInvocation: async () => null,
    persistAgentRunActivity: async () => {},
    persistAgentRunSelection: async () => ({ id: "run-1" }),
    serializeAgentRun: (run) => run,
    persistBoardWebhookEvents: async () => ["board-1"],
    persistAgentWebhookEvents: async () => ["agent-1"],
    persistAgentTaskRunPromptWebhooks: async () => [],
    persistAgentWebhookEvent: async () => "selection-1",
    persistAgentRunTriggerWebhooks: async () => [],
  };
  const params = {
    text: "Hello", taskId: 99, creatorId: 6, ownerId: 6,
    currentUser: { id: 6, displayName: "Ada" }, ...overrides,
  };
  return { calls, run: () => persistComment(dependencies, params, params.text, 6, 10, []) };
}

const selection = { agentId: "picked", activityId: "activity-2", option: { value: "yes", label: "Yes" } };

for (const [name, overrides, activityId] of [
  ["inbound email", { inboundEmailId: "email-1" }, null],
  ["agent run activity", { agentRunActivity: { id: "activity-1" } }, "activity-1"],
  ["agent run selection", { agentRunSelection: selection }, "activity-2"],
]) {
  test(`${name} comment writes return only ids`, async () => {
    const { calls, run } = fixture(overrides);
    const result = await run();
    assert.equal(result.comment.id, 501);
    assert.equal(calls.taskUpdates.length, 1);
    const [taskUpdate] = calls.taskUpdates;
    assert.deepEqual(taskUpdate.where, { id: 99 });
    assert.deepEqual(taskUpdate.data.totalComments, { increment: 1 });
    assert.deepEqual(taskUpdate.data.updatedByUserIds, { push: 6 });
    assert.deepEqual(taskUpdate.select, { id: true });
    assert.deepEqual(
      calls.activityUpdates.map(({ where, select }) => ({ where, select })),
      activityId ? [{ where: { id: activityId }, select: { id: true } }] : [],
    );
  });
}

test("direct reply notification write returns only its id", async () => {
  const { calls, run } = fixture({ directReplyUserId: 7 });
  const result = await run();
  assert.equal(result.resolvedDirectReplyUserId, 7);
  assert.equal(calls.taskUpdates.length, 0);
  assert.equal(calls.notificationCreates.length, 1);
  const [{ data, select }] = calls.notificationCreates;
  assert.equal(data.userId, 7);
  assert.equal(data.commentId, 501);
  assert.equal(data.directReply, true);
  assert.deepEqual(select, { id: true });
});
