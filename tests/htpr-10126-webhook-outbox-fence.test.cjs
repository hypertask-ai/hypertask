const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
let loadId = 0;

const stub = (file, exports) => {
  const filename = path.join(root, file);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
};

const load = (files, mocks, entry) => {
  for (const file of files) delete require.cache[path.join(root, file)];
  for (const [file, exports] of Object.entries(mocks)) stub(file, exports);
  const jiti = require("jiti")(
    path.join(root, `tests/htpr-10126-webhook-outbox-${++loadId}.cjs`),
    { interopDefault: true, alias: { "@": path.join(root, "src") }, cache: false },
  );
  return jiti(path.join(root, entry));
};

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
  const module = load(
    ["src/lib/prisma.ts", "src/lib/webhooks/credentialScope.ts", "src/lib/mcp/webhooks/delivery.ts",
      "src/lib/agentWebhooks/queue.ts", "src/lib/agentWebhooks/delivery.ts"],
    {
      "src/lib/prisma.ts": { default: prisma },
      "src/lib/webhooks/credentialScope.ts": { webhookCredentialAllows: async () => true },
      "src/lib/mcp/webhooks/delivery.ts": {
        postSignedWebhook: async () => ({ ok, statusCode: ok ? 200 : 503, error: ok ? null : "boom" }),
      },
      "src/lib/agentWebhooks/queue.ts": {
        queueAgentWebhookDelivery: async (...args) => queued.push(args),
      },
    },
    "src/lib/agentWebhooks/delivery.ts",
  );
  return { module, updates, health, queued };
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
  const module = load(
    ["src/lib/prisma.ts", "src/lib/webhooks/credentialScope.ts", "src/lib/mcp/webhooks/delivery.ts",
      "src/lib/mcp/webhooks/queue.ts", "src/lib/mcp/webhooks/outboxDelivery.ts"],
    {
      "src/lib/prisma.ts": { default: prisma },
      "src/lib/webhooks/credentialScope.ts": { webhookCredentialAllows: async () => true },
      "src/lib/mcp/webhooks/delivery.ts": {
        postSignedWebhook: async () => ({ ok: false, statusCode: 503, error: "boom", durationMs: 5 }),
      },
      "src/lib/mcp/webhooks/queue.ts": {
        queueBoardWebhookDelivery: async (...args) => queued.push(args),
      },
    },
    "src/lib/mcp/webhooks/outboxDelivery.ts",
  );
  return { module, queued };
};

test("a delivery is claimed only while it has attempts and no live lease", async () => {
  const { module, updates } = loadAgent();
  await module.deliverAgentWebhook("d1");

  const claim = updates.find(({ data }) => data.status === "processing");
  assert.ok(claim, "deliverAgentWebhook must claim through updateMany");
  assert.deepEqual(claim.where.status, { in: ["pending", "retrying"] });
  assert.deepEqual(
    claim.where.attemptCount,
    { lt: module.AGENT_WEBHOOK_MAX_ATTEMPTS },
    "an exhausted row can never be claimed",
  );
});

test("a failure write that lost its lease is skipped and writes no health", async (t) => {
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args));
  const { module, health, queued } = loadAgent({ ok: false, fenceMiss: true });

  assert.deepEqual(await module.deliverAgentWebhook("d1"), { status: "skipped" });
  assert.deepEqual(health, [], "the stale worker must not report subscription health");
  assert.deepEqual(queued, [], "the stale worker must not enqueue a retry");
  assert.deepEqual(errors, [], "the stale worker must not report a dead delivery");
});

test("a late 2xx is still recorded while the row is open", async () => {
  const { module, updates, health } = loadAgent({ ok: true, fenceMiss: true });

  assert.deepEqual(await module.deliverAgentWebhook("d1"), { status: "delivered", statusCode: 200 });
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
  const { module, health } = loadAgent({ ok: true, fenceMiss: true, graftMiss: true });

  assert.deepEqual(await module.deliverAgentWebhook("d1"), { status: "skipped" });
  assert.deepEqual(health, []);
});

test("the sweep spends an attempt on a stale lease and fails exhausted rows", async () => {
  const { module, updates } = loadAgent();
  await module.sweepAgentWebhookDeliveries();

  const reclaim = updates.find(({ where }) => where.status === "processing");
  assert.ok(reclaim, "the sweep must reclaim stale processing rows");
  assert.deepEqual(reclaim.data.attemptCount, { increment: 1 });

  const exhausted = updates.find(({ data }) => data.status === "failed");
  assert.ok(exhausted, "rows at the attempt limit must stop retrying");
  assert.deepEqual(exhausted.where.attemptCount, { gte: module.AGENT_WEBHOOK_MAX_ATTEMPTS });
});

test("a board failure write that lost its lease does not enqueue a retry", async () => {
  const { module, queued } = loadBoard({ fenceMiss: true });

  assert.deepEqual(await module.deliverBoardWebhook("d1"), { status: "skipped" });
  assert.deepEqual(queued, []);
});
