const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const loadAgent = ({ ok = true, fenceMiss = false, graftMiss = false } = {}) => {
  const updates = [];
  const health = [];
  const queued = [];
  const row = {
    id: "d1", event: "webhook.test", payload: { event: "webhook.test" }, attemptCount: 0, subscriptionId: "sub-1",
    subscription: {
      active: true, agentId: "agent-1", projectId: null, url: "https://example.test/hook", secret: "fixture",
      authHeaderName: null, authHeaderValue: null, agent: { revokedAt: null, userId: 6 },
    },
  };
  const prisma = {
    agentWebhookDelivery: {
      updateMany: async ({ where, data }) => {
        updates.push({ where, data });
        if (data.status === "processing") return { count: 1 };
        if (where.status?.notIn) return { count: graftMiss ? 0 : 1 };
        if (where.attemptCount?.gte) return { count: 0 };
        return { count: fenceMiss ? 0 : 1 };
      },
      findFirst: async ({ where }) => {
        assert.ok(where.processingAt instanceof Date, "the row is re-read under its own lease");
        return row;
      },
      findUnique: async () => row,
      deleteMany: async () => ({ count: 0 }),
      findMany: async () => [],
    },
    agentWebhookSubscription: {
      updateMany: async ({ data }) => {
        health.push(data);
        return { count: 1 };
      },
    },
    $transaction: async (operation) => Array.isArray(operation) ? Promise.all(operation) : operation(prisma),
  };
  const delivery = loadModule("src/lib/agentWebhooks/delivery.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/webhooks/credentialScope": { webhookCredentialAllows: async () => true },
    "@/lib/webhooks/signingKeyStore": { openWebhookSigningKey: (value) => value },
    "@/lib/mcp/webhooks/delivery": {
      postSignedWebhook: async () => ({ ok, statusCode: ok ? 200 : 503, error: ok ? null : "boom" }),
    },
    "./queue": {
      queueAgentWebhookDelivery: async (...args) => queued.push(args),
    },
  });
  return { delivery, updates, health, queued };
};

const loadBoard = ({ fenceMiss = false } = {}) => {
  const queued = [];
  const prisma = {
    boardWebhookDelivery: {
      updateMany: async ({ data }) => (
        data.status === "processing" ? { count: 1 } : { count: fenceMiss ? 0 : 1 }
      ),
      findFirst: async ({ where }) => {
        assert.ok(where.processingAt instanceof Date, "the row is re-read under its own lease");
        return {
          id: where.id, event: "task.created", payload: {}, payloadBody: "{}", attemptCount: 0,
          subscriptionId: "sub-1",
          subscription: {
            active: true, agentId: null, projectId: null,
            url: "https://example.test/hook", secret: "fixture",
          },
        };
      },
      update: async () => ({}),
    },
    boardWebhookAttempt: { create: async ({ data }) => data },
    webhookSubscription: { update: async ({ data }) => data },
    $transaction: async (operation) => operation(prisma),
  };
  const delivery = loadModule("src/lib/mcp/webhooks/outboxDelivery.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/webhooks/credentialScope": { webhookCredentialAllows: async () => true },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "./delivery": {
      postSignedWebhook: async () => ({ ok: false, statusCode: 503, error: "boom", durationMs: 5 }),
    },
    "./queue": {
      queueBoardWebhookDelivery: async (...args) => queued.push(args),
    },
  });
  return { delivery, queued };
};

test("a delivery is claimed only while it has attempts and no live lease", async () => {
  const { delivery, updates } = loadAgent();
  await delivery.deliverAgentWebhook("d1");

  const claim = updates.find(({ data }) => data.status === "processing");
  assert.ok(claim, "deliverAgentWebhook must claim through updateMany");
  assert.deepEqual(claim.where.status, { in: ["pending", "retrying"] });
  assert.deepEqual(
    claim.where.attemptCount,
    { lt: delivery.AGENT_WEBHOOK_MAX_ATTEMPTS },
    "an exhausted row can never be claimed",
  );
});

test("a failure write that lost its lease is skipped and writes no health", async (t) => {
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args));
  const { delivery, health, queued } = loadAgent({ ok: false, fenceMiss: true });

  assert.deepEqual(await delivery.deliverAgentWebhook("d1"), { status: "skipped" });
  assert.deepEqual(health, [], "the stale worker must not report subscription health");
  assert.deepEqual(queued, [], "the stale worker must not enqueue a retry");
  assert.deepEqual(errors, [], "the stale worker must not report a dead delivery");
});

test("a late 2xx is still recorded while the row is open", async () => {
  const { delivery, updates, health } = loadAgent({ ok: true, fenceMiss: true });

  assert.deepEqual(await delivery.deliverAgentWebhook("d1"), { status: "delivered", statusCode: 200 });
  const graft = updates.find(({ where }) => where.status?.notIn);
  assert.deepEqual(
    graft.where.status,
    { notIn: ["delivered", "cancelled"] },
    "the graft skips terminal rows",
  );
  assert.equal(health.length, 1);
  assert.equal(health[0].lastDeliveryOk, true);
});

test("a late 2xx for a closed row revives nothing", async () => {
  const { delivery, health } = loadAgent({ ok: true, fenceMiss: true, graftMiss: true });

  assert.deepEqual(await delivery.deliverAgentWebhook("d1"), { status: "skipped" });
  assert.deepEqual(health, []);
});

test("the sweep spends an attempt on a stale lease and fails exhausted rows", async () => {
  const { delivery, updates } = loadAgent();
  await delivery.sweepAgentWebhookDeliveries();

  const reclaim = updates.find(({ where }) => where.status === "processing");
  assert.ok(reclaim, "the sweep must reclaim stale processing rows");
  assert.deepEqual(reclaim.data.attemptCount, { increment: 1 });

  const exhausted = updates.find(({ data }) => data.status === "failed");
  assert.ok(exhausted, "rows at the attempt limit must stop retrying");
  assert.deepEqual(exhausted.where.attemptCount, { gte: delivery.AGENT_WEBHOOK_MAX_ATTEMPTS });
});

test("a board failure write that lost its lease does not enqueue a retry", async () => {
  const { delivery, queued } = loadBoard({ fenceMiss: true });

  assert.deepEqual(await delivery.deliverBoardWebhook("d1"), { status: "skipped" });
  assert.deepEqual(queued, []);
});
