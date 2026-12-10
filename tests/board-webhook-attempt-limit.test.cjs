const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const load = () => {
  const updates = [];
  const prisma = {
    boardWebhookDelivery: {
      updateMany: async ({ where, data }) => {
        updates.push({ where, data });
        return { count: 1 };
      },
      deleteMany: async () => ({ count: 0 }),
      findMany: async () => [],
      findFirst: async () => null,
      update: async () => ({}),
    },
    webhookSubscription: { update: async () => ({}) },
    $transaction: async (operation) => operation(prisma),
  };

  const stubs = {
    "@/lib/prisma": { default: prisma },
    "./delivery": {
      postSignedWebhook: async () => ({ ok: true, statusCode: 200, error: null }),
    },
    "./queue": {
      queueBoardWebhookDelivery: async () => ({}),
    },
  };
  return {
    updates,
    module: loadModule("src/lib/mcp/webhooks/outboxDelivery.ts", stubs, { cache: new Map() }),
  };
};

test("reclaiming a stale lease spends an attempt", async () => {
  const { updates, module } = load();
  await module.sweepBoardWebhookDeliveries();

  const reclaim = updates.find((u) => u.where.status === "processing");
  assert.ok(reclaim, "the sweep must reclaim stale processing rows");
  assert.deepEqual(
    reclaim.data.attemptCount,
    { increment: 1 },
    "an abandoned claim counts against BOARD_WEBHOOK_MAX_ATTEMPTS",
  );
});

test("a reclaimed row past the attempt limit is failed, not retried", async () => {
  const { updates, module } = load();
  await module.sweepBoardWebhookDeliveries();

  const giveUp = updates.find((u) => u.data.status === "failed");
  assert.ok(giveUp, "rows at the attempt limit must stop retrying");
  assert.deepEqual(giveUp.where.attemptCount, {
    gte: module.BOARD_WEBHOOK_MAX_ATTEMPTS,
  });
});

test("a delivery at the attempt limit cannot be claimed", async () => {
  const { updates, module } = load();
  await module.deliverBoardWebhook("d1");

  const claim = updates.find((u) => u.data.status === "processing");
  assert.ok(claim, "deliverBoardWebhook must claim through updateMany");
  assert.deepEqual(
    claim.where.attemptCount,
    { lt: module.BOARD_WEBHOOK_MAX_ATTEMPTS },
    "the claim itself must refuse an exhausted row",
  );
});

test("a stale processing row is never re-claimed by a worker", async () => {
  const { updates, module } = load();
  await module.deliverBoardWebhook("d1");

  const claim = updates.find((u) => u.data.status === "processing");
  assert.deepEqual(
    claim.where.status,
    { in: ["pending", "retrying"] },
    "only the sweep spends an attempt and returns a stale row to retrying",
  );
});
