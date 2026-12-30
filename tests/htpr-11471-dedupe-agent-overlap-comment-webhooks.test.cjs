const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const { persistComment } = loadModule("src/utils/controllers/comments/persistComment.ts", {
  "./agentCommentFanout": { findCommentWebhookAgentIds: async () => ["assigned"] },
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function withTimeout(promise, message) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), 1000); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function fixture({ agentId = null, mentions = [], selection, overrides = {} } = {}) {
  const calls = { agentReads: 0, created: null, inputs: [] };
  const tx = {
    $queryRaw: async () => [{ id: 99 }],
    task: {
      findFirst: async () => ({ id: 99, ticketNumber: "QA-99", projectId: 15, title: "Task", updatedByUserIds: [] }),
      update: async () => ({}),
    },
    agent: { findUnique: async () => { calls.agentReads += 1; return { displayName: " Robot " }; } },
    agentRunActivity: { update: async ({ data }) => { calls.activity = data; } },
    comment: {
      create: async ({ data }) => { calls.created = data; return { id: 501, text: data.text, createdAt: new Date(0) }; },
    },
  };
  const branch = (name, ids) => async (_tx, input) => {
    calls.inputs.push({ name, input });
    return overrides[name] ? overrides[name](input) : ids(input);
  };
  const dependencies = {
    prisma: { $transaction: (run) => run(tx) },
    taskWriteAccessWhere: () => ({}),
    claimPendingAgentInvocation: async () => null,
    persistAgentRunSelection: async () => ({ id: "run-1" }),
    serializeAgentRun: (run) => run,
    persistBoardWebhookEvents: branch("board", () => ["board-1"]),
    persistAgentWebhookEvents: branch("assigned", () => ["assigned-1"]),
    persistAgentTaskRunPromptWebhooks: branch("prompt", () => ["prompt-1"]),
    persistAgentWebhookEvent: branch("selection", () => "selection-1"),
    persistAgentRunTriggerWebhooks: branch("mention", ({ agentId: id }) => [`mention-${id}`]),
  };
  const params = {
    text: "Hello", taskId: 99, creatorId: 6, ownerId: 6, agentId,
    currentUser: { id: 6, displayName: "Ada" }, agentRunSelection: selection,
  };
  return { calls, run: () => persistComment(dependencies, params, "Hello", 6, 10, mentions) };
}

const named = (calls, name) => calls.inputs.filter((call) => call.name === name).map(({ input }) => input);

test("an agent comment reads its agent once and names it on the comment and webhooks", async () => {
  const { calls, run } = fixture({ agentId: "author", mentions: ["author", "other"] });
  const result = await run();
  assert.equal(calls.agentReads, 1);
  assert.equal(calls.created.agentDisplayName, " Robot ");
  const actor = { userId: 6, agentId: "author", displayName: "Robot" };
  assert.deepEqual(named(calls, "assigned")[0].actor, actor);
  assert.deepEqual(named(calls, "mention").map((input) => [input.agentId, input.actor]), [["other", actor]]);
  assert.equal(named(calls, "prompt").length, 0);
  assert.deepEqual(result.webhookDeliveryIds, ["assigned-1", "mention-other"]);
});

test("webhook branches overlap and keep delivery id order when they finish in reverse", async () => {
  const started = [];
  const allStarted = deferred();
  const hold = (name, value) => (input) => {
    const gate = deferred();
    started.push({ name, finish: () => gate.resolve(value(input)) });
    if (started.length === 6) allStarted.resolve();
    return gate.promise;
  };
  const { calls, run } = fixture({
    mentions: ["a", "picked", "b"],
    selection: { agentId: "picked", activityId: "activity-1", option: { value: "yes", label: "Yes" } },
    overrides: {
      board: hold("board", () => ["board-1"]),
      assigned: hold("assigned", () => ["assigned-1"]),
      prompt: hold("prompt", () => ["prompt-1"]),
      selection: hold("selection", () => "selection-1"),
      mention: hold("mention", ({ agentId }) => [`mention-${agentId}`]),
    },
  });
  const pending = run();
  await withTimeout(allStarted.promise, "webhook branches ran sequentially");
  for (const { finish } of started.reverse()) {
    finish();
    await new Promise(setImmediate);
  }
  const result = await pending;
  const ids = ["assigned-1", "prompt-1", "selection-1", "mention-a", "mention-b"];
  assert.deepEqual(result.boardWebhookDeliveryIds, ["board-1"]);
  assert.deepEqual(result.webhookDeliveryIds, ids);
  assert.deepEqual(calls.activity.commentAgentWebhookDeliveryIds, ids);
});

test("a rejected webhook branch propagates only after its siblings settle", async () => {
  const failure = new Error("board failed");
  const sibling = deferred();
  const { run } = fixture({
    mentions: ["a"],
    overrides: { board: () => { throw failure; }, mention: () => sibling.promise },
  });
  let settled = false;
  const outcome = run().then(() => null, (error) => error).finally(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(settled, false);
  sibling.resolve(["mention-a"]);
  assert.equal(await outcome, failure);
});
