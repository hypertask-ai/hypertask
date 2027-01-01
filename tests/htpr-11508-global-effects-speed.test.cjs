const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const ACTOR = { id: 6, displayName: "Actor" };
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function harness() {
  const started = [];
  const calls = {};
  const background = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const hold = (name, value) => async (...args) => {
    started.push(name);
    calls[name] = args;
    await held;
    return value;
  };
  const effects = loadModule("src/lib/api/task-writes/create-global-effects.ts", {
    "@prisma/client": { Prisma: {} },
    "@vercel/functions": { waitUntil: (work) => background.push(work) },
    "@/lib/prisma": { default: {
      comment: { create: hold("comment", { id: 77 }) },
      task: { findUnique: async () => ({ updatedByUserIds: [ACTOR.id] }) },
      notification: { create: hold("agent-notification", { id: 5 }) },
      taskRelations: { create: hold("relation", { id: 4 }) },
      drafts: { createMany: async () => {} },
    } },
    "@/utils/controllers/activities/createAssignedActivity": { assignmentActivityUserSelect: { id: true } },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: hold("human-notification") },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" },
    "@/lib/agentWebhooks/outbox": { markAgentTaskCreatedReady: async () => {}, emitAgentTaskCreatedWebhook: async () => {} },
    "@/utils/controllers/turbopuffer/turbopufferHelper": {
      upsertTaskToTurbopuffer: async () => {},
      upsertCommentToTurbopuffer: async (id) => { started.push(`index-${id}`); },
    },
    "@/lib/queues/generateSummary": { default: async ({ taskId }) => { started.push(`summary-${taskId}`); } },
    "@/lib/ai/labelClassifier": { classifyNewTaskAiLabels: async () => {} },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
  });
  return { effects, started, calls, background, release };
}

const human = { id: 3, assignerId: 6, assigner: ACTOR, userId: 8, user: { id: 8, displayName: "Assignee" }, agentId: null, agent: null };
const agent = { ...human, agentId: "agent", agent: { id: "agent", userId: 9, revokedAt: null } };

test("assignee persistence loads its relations with a join", async () => {
  const { effects } = harness();
  let created;
  const row = await effects.persistAssignee({
    assignees: { create: async (args) => { created = args; return { id: 3 }; } },
    follower: { deleteMany: async () => {} },
  }, ACTOR, 41, { userId: 8 });
  assert.equal(created.relationLoadStrategy, "join");
  assert.deepEqual(row, { id: 3 });
});

for (const [name, assign, expected] of [
  ["an agent notification", agent, ["agent-notification", "comment"]],
  ["a human notification", human, ["comment", "human-notification"]],
  ["no notification for a self-assignment", { ...human, userId: ACTOR.id }, ["comment"]],
  ["no notification for a revoked agent", { ...agent, agent: { ...agent.agent, revokedAt: new Date(0) } }, ["comment"]],
  ["a notification without an assigner", { ...human, assigner: null, assignerId: null }, ["human-notification"]],
]) {
  test(`assignment activity overlaps ${name}`, async () => {
    const { effects, started, calls, release } = harness();
    const pending = effects.createAssigneeActivityAndNotification(ACTOR, 41, 15, assign, "assigner-agent");
    await nextTurn();
    await nextTurn();
    assert.deepEqual([...started].sort(), expected);
    release();
    assert.equal(await pending, expected.includes("comment") ? 77 : undefined);
    if (calls.comment) assert.deepEqual(calls.comment[0].select, { id: true });
    const payload = { assignId: 3, taskId: 41, projectId: 15, type: "Assigned", fromUserId: 6, fromAgentId: "assigner-agent" };
    if (calls["agent-notification"]) assert.deepEqual(calls["agent-notification"], [{ data: { ...payload, agentId: "agent", userId: 9 }, select: { id: true } }]);
    if (calls["human-notification"]) assert.deepEqual(calls["human-notification"], [8, 15, 41, { ...payload, userId: 8 }]);
  });
}

test("a task made from a comment overlaps its backlink and relation before indexing", async () => {
  const { effects, started, calls, background, release } = harness();
  effects.schedulePostCreateWork({
    task: { id: 42, projectId: 15, project: { teamId: null }, sectionId: 9, userId: 6, uniqueIndex: 2, ticketNumber: "T-2", title: "New" },
    userId: 6,
    projectId: 15,
    originUserId: 6,
    createTaskFromComment: { task: { id: 41, projectId: 15, uniqueIndex: 1 }, commentIndex: 3 },
  });
  await nextTurn();
  await nextTurn();
  assert.deepEqual(started.filter((name) => name !== "summary-42").sort(), ["comment", "relation"]);
  release();
  await Promise.all(background);
  assert.deepEqual(started.filter((name) => name !== "summary-42").slice(2).sort(), ["index-77", "summary-41"]);
  assert.deepEqual(calls.comment[0].select, { id: true });
  assert.equal(calls.comment[0].data.taskId, 41);
  assert.deepEqual(calls.relation, [{ data: { sourceTaskId: 41, targetTaskId: 42, relationType: "RelatedTo" }, select: { id: true } }]);
});
