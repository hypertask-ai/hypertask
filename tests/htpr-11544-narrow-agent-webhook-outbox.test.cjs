const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const ID_ONLY = { id: true };
const ACTOR = { userId: 6, displayName: "Valentin" };

function harness({ source = null } = {}) {
  const calls = { creates: [], updates: [], queued: [] };
  const agentWebhookDelivery = {
    findFirst: async () => source,
    create: async (query) => {
      calls.creates.push(query);
      return { id: query.data.id };
    },
  };
  const tx = {
    $queryRaw: async () => [{ id: 42 }],
    agentWebhookDelivery,
    agentWebhookSubscription: {
      findMany: async () => [{ id: "sub-a", agentId: "agent-a" }],
    },
    task: {
      findUnique: async () => ({
        id: 42,
        ticketNumber: "HTPR-42",
        projectId: 15,
        title: "Webhook payload",
        userId: 6,
        agentId: null,
        assignees: [],
        taskLabels: [],
      }),
      update: async (query) => {
        calls.updates.push(query);
        return { id: query.where.id };
      },
    },
    user: { findUnique: async () => null },
  };
  const outbox = loadModule("src/lib/agentWebhooks/outbox.ts", {
    "@/lib/webhooks/credentialScope": { webhookCredentialAllows: async () => true },
    "@/lib/agentRuns/model": { NONTERMINAL_AGENT_RUN_STATUSES: [] },
    "./queue": { queueAgentWebhookDelivery: async (id) => { calls.queued.push(id); } },
    "@/lib/prisma": { default: { agentWebhookDelivery } },
  });
  return { calls, outbox, tx };
}

test("marking a created task pending returns only the id", async () => {
  const { calls, outbox, tx } = harness();
  assert.equal(await outbox.persistAgentTaskCreatedPending(tx, 42), undefined);
  assert.equal(calls.updates.length, 1);
  const [{ where, data, select }] = calls.updates;
  assert.deepEqual(where, { id: 42 });
  assert.ok(data.agentTaskCreatedPendingAt instanceof Date);
  assert.equal(data.agentTaskCreatedReadyAt, null);
  assert.equal(data.agentTaskCreatedEmittedAt, null);
  assert.deepEqual(select, ID_ONLY);
});

test("a test delivery returns only the id and is queued", async () => {
  const { calls, outbox } = harness();
  const id = await outbox.createAgentWebhookTestDelivery({
    subscriptionId: "sub-a", agentId: "agent-a", projectId: 15,
  });
  assert.equal(calls.creates.length, 1);
  const [{ data, select }] = calls.creates;
  assert.equal(data.id, id);
  assert.equal(data.subscriptionId, "sub-a");
  assert.equal(data.event, "webhook.test");
  assert.equal(data.payload.deliveryId, id);
  assert.deepEqual(select, ID_ONLY);
  assert.deepEqual(calls.queued, [id]);
});

test("a replay keeps the source payload, returns only the id and is queued", async () => {
  const { calls, outbox } = harness({
    source: {
      event: "task.updated",
      payload: { deliveryId: "old", event: "task.updated", taskId: 42 },
      subscription: { agentId: "agent-a", projectId: 15 },
    },
  });
  const id = await outbox.replayAgentWebhookDelivery({ deliveryId: "old", subscriptionId: "sub-a" });
  assert.notEqual(id, "old");
  assert.deepEqual(calls.creates, [{
    data: {
      id,
      subscriptionId: "sub-a",
      event: "task.updated",
      payload: { deliveryId: id, event: "task.updated", taskId: 42 },
    },
    select: ID_ONLY,
  }]);
  assert.deepEqual(calls.queued, [id]);
});

test("a task update event writes a delivery that returns only the id", async () => {
  const { calls, outbox, tx } = harness();
  const changes = { title: { from: "Old", to: "Webhook payload" } };
  const ids = await outbox.persistAgentTaskUpdatedWebhook(tx, { taskId: 42, actor: ACTOR, changes });
  assert.equal(calls.creates.length, 1);
  const [{ data, select }] = calls.creates;
  assert.deepEqual(ids, [data.id]);
  assert.equal(data.event, "task.updated");
  assert.deepEqual(data.payload.changes, changes);
  assert.deepEqual(select, ID_ONLY);
  assert.equal(calls.updates.length, 0);
});

test("a task created event marks the task emitted and returns only ids", async () => {
  const { calls, outbox, tx } = harness();
  const ids = await outbox.persistAgentTaskCreatedWebhook(tx, { taskId: 42, actor: ACTOR });
  assert.deepEqual(ids, calls.creates.map(({ data }) => data.id));
  assert.equal(calls.creates.length, 1);
  assert.deepEqual(calls.creates[0].select, ID_ONLY);
  assert.equal(calls.updates.length, 1);
  const [{ where, data, select }] = calls.updates;
  assert.deepEqual(where, { id: 42 });
  assert.equal(data.agentTaskCreatedPendingAt, null);
  assert.equal(data.agentTaskCreatedReadyAt, null);
  assert.ok(data.agentTaskCreatedEmittedAt instanceof Date);
  assert.deepEqual(select, ID_ONLY);
});
