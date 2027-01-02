const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const { applyManagerLeaseAction, readManagerLeaseOperation } = loadModule("src/lib/flags/managerLease.ts", {
  "@/lib/flags": { FeatureFlagApprovalError: class extends Error {} },
});
const now = new Date("2026-12-31T08:00:00.000Z");
const operation = { agentId: "manager-1", operationId: "op-0000000000000001" };

test("reading a lease operation selects only the returned fields", async () => {
  const expiresAt = new Date(now.getTime() + 60_000);
  const rows = [{ action: "take", expiresAt }, null];
  const queries = [];
  const tx = { managerLeaseOperation: { findUnique: async (query) => { queries.push(query); return rows.shift(); } } };
  assert.deepEqual(await readManagerLeaseOperation(tx, operation), { action: "take", expiresAt });
  assert.equal(await readManagerLeaseOperation(tx, operation), null);
  const expected = { where: { agentId_operationId: operation }, select: { action: true, expiresAt: true } };
  assert.deepEqual(queries, [expected, expected]);
});

test("remembering a lease operation keeps its data and returns only the operation id", async () => {
  const grantHash = "a".repeat(64);
  const receipts = [];
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async () => [{ id: 1 }],
    managerLeaseGrant: {
      findUnique: async () => ({
        agentId: operation.agentId, session: "lead", tokenHash: grantHash, ttlMinutes: 30,
        expiresAt: new Date(now.getTime() + 60_000), releasedAt: null, replacedAt: null, endedReason: null,
      }),
      update: async () => ({}),
    },
    managerLeaseOperation: {
      findUnique: async () => null,
      create: async (query) => { receipts.push(query); return { operationId: query.data.operationId }; },
    },
  };
  const result = await applyManagerLeaseAction(tx, { ...operation, action: "release", grantHash, now });
  assert.deepEqual(result, { expiresAt: null });
  assert.deepEqual(receipts, [{
    data: { ...operation, action: "release", grantHash, expiresAt: null },
    select: { operationId: true },
  }]);
});

test("a delivery that lost its lease updates subscription health and returns only the id", async () => {
  const counts = [1, 0, 1];
  const healthUpdates = [];
  const prisma = {
    boardWebhookDelivery: {
      updateMany: async () => ({ count: counts.shift() }),
      findFirst: async () => ({
        id: "delivery-1", subscriptionId: "sub-1", event: "task.created", attemptCount: 0,
        payload: { event: "task.created" }, payloadBody: '{"event":"task.created"}',
        subscription: { active: true, url: "https://receiver.example.test", secret: "fixture" },
      }),
    },
    webhookSubscription: { update: async (query) => { healthUpdates.push(query); return { id: query.where.id }; } },
    $transaction: async (run) => run(prisma),
  };
  const { deliverBoardWebhook } = loadModule("src/lib/mcp/webhooks/outboxDelivery.ts", {
    "@/lib/prisma": { default: prisma },
    "./delivery": { postSignedWebhook: async () => ({ ok: true, statusCode: 200, error: null, durationMs: 5 }) },
    "./queue": { queueBoardWebhookDelivery: async () => {} },
  });
  assert.equal((await deliverBoardWebhook("delivery-1")).status, "delivered");
  assert.deepEqual(counts, []);
  assert.equal(healthUpdates.length, 1);
  const [{ where, data, select }] = healthUpdates;
  assert.deepEqual(where, { id: "sub-1" });
  assert.ok(data.lastDeliveryAt instanceof Date);
  assert.equal(data.lastDeliveryOk, true);
  assert.deepEqual(select, { id: true });
});
