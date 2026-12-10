const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const load = ({ fenceMiss, graftMiss = false, ok = true }) => {
  const writes = [];
  const prisma = {
    boardWebhookDelivery: {
      updateMany: async ({ where, data }) => {
        if (data.status === "processing") return { count: 1 };
        if (where.status && where.status.notIn) {
          writes.push(`graft:${data.status}`);
          return { count: graftMiss ? 0 : 1 };
        }
        writes.push(`delivery:${data.status}`);
        return { count: fenceMiss ? 0 : 1 };
      },
      findFirst: async ({ where }) => {
        assert.ok(
          where.processingAt instanceof Date,
          "delivery re-read must revalidate the lease",
        );
        return {
          id: where.id,
          event: "task.created",
          payload: { event: "task.created" },
          payloadBody: '{"event":"task.created"}',
          attemptCount: 0,
          subscriptionId: "sub-1",
          subscription: {
            active: true,
            url: "https://example.test/hook",
            secret: "s",
          },
        };
      },
      update: async () => ({}),
    },
    boardWebhookAttempt: {
      create: async ({ data }) => {
        writes.push(`attempt:${data.attemptNumber}:${data.durationMs}`);
        return data;
      },
    },
    webhookSubscription: {
      update: async ({ data }) => {
        writes.push(`subscription:${data.lastDeliveryOk}`);
        return {};
      },
    },
    $transaction: async (operation) => operation(prisma),
  };

  const stubs = {
    "@/lib/prisma": { default: prisma },
    "./delivery": {
      postSignedWebhook: async () => ({
        ok,
        statusCode: ok ? 200 : 500,
        error: ok ? null : "boom",
        durationMs: 42,
      }),
    },
    "./queue": {
      queueBoardWebhookDelivery: async () => ({}),
    },
  };
  return {
    writes,
    module: loadModule("src/lib/mcp/webhooks/outboxDelivery.ts", stubs, { cache: new Map() }),
  };
};

test("a 2xx whose lease went stale is still recorded as delivered", async () => {
  const success = load({ fenceMiss: true, ok: true });
  const result = await success.module.deliverBoardWebhook("d1");

  assert.deepEqual(result, { status: "delivered", statusCode: 200 });
  assert.deepEqual(success.writes, [
    "delivery:delivered",
    "graft:delivered",
    "subscription:true",
  ]);
  assert.equal(success.writes.includes("attempt:1:42"), false);
});

test("a 2xx for a cancelled or delivered row revives nothing", async () => {
  const success = load({ fenceMiss: true, graftMiss: true, ok: true });
  const result = await success.module.deliverBoardWebhook("d1");

  assert.deepEqual(result, { status: "delivered", statusCode: 200 });
  assert.deepEqual(success.writes, ["delivery:delivered", "graft:delivered"]);
});

test("a failed post whose lease went stale does not write subscription health", async () => {
  const failure = load({ fenceMiss: true, ok: false });
  await failure.module.deliverBoardWebhook("d1");
  assert.deepEqual(failure.writes, ["delivery:retrying"]);
});

test("the owning worker records the outcome on both rows", async () => {
  const success = load({ fenceMiss: false, ok: true });
  await success.module.deliverBoardWebhook("d1");
  assert.deepEqual(success.writes, [
    "delivery:delivered",
    "attempt:1:42",
    "subscription:true",
  ]);

  const failure = load({ fenceMiss: false, ok: false });
  await failure.module.deliverBoardWebhook("d1");
  assert.deepEqual(failure.writes, [
    "delivery:retrying",
    "attempt:1:42",
    "subscription:false",
  ]);
});
