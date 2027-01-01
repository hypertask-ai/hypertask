const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const { prepareCommentNotifications } = loadModule("src/utils/controllers/comments/prepareCommentNotifications.ts");

const TASK_ID = 20;
const CREATOR_ID = 6;
const HYPER_AI_ID = 332;

async function post({ task, ...context } = {}) {
  const calls = { update: [], updateMany: [], broadcasts: [] };
  await prepareCommentNotifications({
    dependencies: {
      recordHyperAiCommentOrigin: async () => {},
      scheduleCommentSummaryGeneration: async () => {},
      upsertCommentToTurbopuffer: async () => {},
      scheduleTaskSummaryGeneration: async () => {},
      broadcastInboxChange: async (id) => { calls.broadcasts.push(["inbox", id]); },
      broadcastBoardChange: async (id) => { calls.broadcasts.push(["board", id]); },
      prisma: {
        task: {
          update: async (args) => {
            calls.update.push(args);
            return { id: TASK_ID };
          },
          updateMany: async (args) => {
            calls.updateMany.push(args);
            return { count: 1 };
          },
        },
      },
    },
    task: { id: TASK_ID, projectId: 15, userId: 7, waitingOnUserId: null, updatedByUserIds: [], ...task },
    creatorId: CREATOR_ID,
    creatorIdNum: CREATOR_ID,
    hyperAiId: HYPER_AI_ID,
    taskId: TASK_ID,
    agentId: null,
    transactionResult: {
      comment: { id: 10, text: "hi", createdAt: new Date(0) },
      resolvedDirectReplyUserId: null,
    },
    ...context,
  });
  return calls;
}

test("posting a comment bumps the task counter and returns only the task id", async () => {
  const before = Date.now();
  const { update } = await post();
  assert.equal(update.length, 1);
  const { lastCommentAt, ...data } = update[0].data;
  assert.ok(lastCommentAt.getTime() >= before && lastCommentAt.getTime() <= Date.now());
  assert.deepEqual({ ...update[0], data }, {
    where: { id: TASK_ID },
    data: { totalComments: { increment: 1 }, updatedByUserIds: { push: CREATOR_ID } },
    select: { id: true },
  });
});

test("a known updater and Hyper AI are not pushed again and the write stays narrow", async () => {
  for (const options of [
    { task: { updatedByUserIds: [CREATOR_ID] } },
    { creatorId: HYPER_AI_ID, creatorIdNum: HYPER_AI_ID },
  ]) {
    const { update } = await post(options);
    assert.equal(update.length, 1);
    assert.deepEqual(Object.keys(update[0].data).sort(), ["lastCommentAt", "totalComments"]);
    assert.deepEqual(update[0].select, { id: true });
  }
});

test("the waiting-on clear and its broadcasts do not need the full task row", async () => {
  const { update, updateMany, broadcasts } = await post({ task: { waitingOnUserId: CREATOR_ID } });
  assert.deepEqual(update.map(({ select }) => select), [{ id: true }]);
  assert.deepEqual(updateMany, [{
    where: { id: TASK_ID, waitingOnUserId: CREATOR_ID },
    data: { waitingOnUserId: null, waitingOnSetById: null, waitingOnSetAt: null },
  }]);
  assert.deepEqual(broadcasts, [["inbox", CREATOR_ID], ["board", 15]]);
});

test("comments whose counter was saved in the transaction are not counted twice", async () => {
  for (const options of [
    { inboundEmailId: "receipt-1" },
    { agentRunActivity: { id: "activity-1" } },
    { agentRunSelection: { id: "selection-1" } },
    { agentRunReplayComment: { id: 10 } },
  ]) {
    assert.deepEqual((await post(options)).update, []);
  }
});
