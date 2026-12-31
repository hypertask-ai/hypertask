const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const EVENT = {
  event: "task.escalated",
  data: {
    task: { id: 7, ticketNumber: "HTPR-7", projectId: 15, title: "Stuck" },
    reason: "blocked",
    actor: { userId: 6, agentId: null },
  },
};

function harness({ denied = [], source = null } = {}) {
  const calls = { checks: [], findFirst: [], create: [], queued: [] };
  const prisma = {
    boardWebhookDelivery: {
      findFirst: async (query) => {
        calls.findFirst.push(query);
        return query.where.manualRetryKey ? null : source;
      },
      create: async (query) => {
        calls.create.push(query);
        return { id: query.data.id };
      },
    },
  };
  const outbox = loadModule("src/lib/mcp/webhooks/outbox.ts", {
    "@/lib/webhooks/credentialScope": {
      webhookCredentialAllows: async (agentId, payload, target) => {
        calls.checks.push({ agentId, payload, target });
        return !denied.includes(target.id);
      },
    },
    "./queue": { queueBoardWebhookDelivery: async (id) => { calls.queued.push(id); } },
    "@/lib/prisma": { default: prisma },
  });
  return { calls, outbox };
}

function transaction(ids, { batch = true } = {}) {
  const calls = { create: [], createMany: [] };
  const boardWebhookDelivery = {
    create: async (query) => {
      calls.create.push(query);
      return { id: query.data.id };
    },
  };
  if (batch) {
    boardWebhookDelivery.createMany = async (query) => {
      calls.createMany.push(query);
      return { count: query.data.length };
    };
  }
  const subscriptions = ids.map((id) => ({
    id, supportsUnassignedEvent: true, agentId: null, createdByAgentId: null, projectId: 15, teamId: null,
  }));
  return { calls, tx: { webhookSubscription: { findMany: async () => subscriptions }, boardWebhookDelivery } };
}

test("two allowed subscriptions are written with one createMany", async () => {
  const { calls, outbox } = harness({ denied: ["sub-denied"] });
  const db = transaction(["sub-a", "sub-denied", "sub-b"]);
  const ids = await outbox.persistBoardWebhookEvent(db.tx, 15, EVENT);
  assert.deepEqual(calls.checks.map(({ target }) => target.id), ["sub-a", "sub-denied", "sub-b"]);
  assert.equal(db.calls.create.length, 0);
  assert.equal(db.calls.createMany.length, 1);
  const rows = db.calls.createMany[0].data;
  assert.deepEqual(rows.map((row) => row.subscriptionId), ["sub-a", "sub-b"]);
  assert.deepEqual(rows.map((row) => row.id), ids);
  assert.equal(new Set(ids).size, 2);
  for (const row of rows) {
    assert.equal(row.event, "task.escalated");
    assert.equal(row.payload.id, row.id);
    assert.equal(row.payloadBody, JSON.stringify(row.payload));
    assert.equal(row.payloadHash, outbox.webhookPayloadHash(row.payload.data));
  }
});

for (const [name, subscriptions, options] of [
  ["createMany is absent", ["sub-a", "sub-b"], { batch: false }],
  ["only one subscription matches", ["sub-a"], {}],
]) {
  test(`single creates return only the id when ${name}`, async () => {
    const { outbox } = harness();
    const db = transaction(subscriptions, options);
    const ids = await outbox.persistBoardWebhookEvent(db.tx, 15, EVENT);
    assert.equal(db.calls.createMany.length, 0);
    assert.deepEqual(db.calls.create.map(({ data }) => data.subscriptionId), subscriptions);
    assert.deepEqual(db.calls.create.map(({ data }) => data.id), ids);
    for (const { select } of db.calls.create) assert.deepEqual(select, { id: true });
  });
}

test("nothing is written when every subscription is refused", async () => {
  const { outbox } = harness({ denied: ["sub-a", "sub-b"] });
  const db = transaction(["sub-a", "sub-b"]);
  assert.deepEqual(await outbox.persistBoardWebhookEvent(db.tx, 15, EVENT), []);
  assert.deepEqual(db.calls, { create: [], createMany: [] });
});

test("a test delivery returns only the id and is queued", async () => {
  const { calls, outbox } = harness();
  const id = await outbox.createBoardWebhookTestDelivery({ subscriptionId: "sub-a", projectId: 15 });
  assert.equal(calls.create.length, 1);
  assert.equal(calls.create[0].data.id, id);
  assert.deepEqual(calls.create[0].select, { id: true });
  assert.deepEqual(calls.queued, [id]);
});

test("a retry reads only the subscription scope and returns only the id", async () => {
  const subscription = { agentId: "agent-1", createdByAgentId: "agent-2", projectId: 15, teamId: "team-1" };
  const source = { event: EVENT.event, payload: { id: "old", ...EVENT }, payloadHash: "hash", subscription };
  const { calls, outbox } = harness({ source });
  const id = await outbox.retryBoardWebhookDelivery({ deliveryId: "old", subscriptionId: "sub-a", idempotencyKey: "key-1" });
  const sourceQuery = calls.findFirst.find(({ where }) => where.id === "old");
  assert.deepEqual(sourceQuery.select.subscription, {
    select: { agentId: true, createdByAgentId: true, projectId: true, teamId: true },
  });
  assert.deepEqual(calls.checks, [{ agentId: "agent-1", payload: source.payload, target: subscription }]);
  assert.equal(calls.create.length, 1);
  assert.equal(calls.create[0].data.id, id);
  assert.deepEqual(calls.create[0].select, { id: true });
  assert.deepEqual(calls.queued, [id]);
});
