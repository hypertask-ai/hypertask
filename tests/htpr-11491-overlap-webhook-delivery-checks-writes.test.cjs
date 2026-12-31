const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness({ ok = true, values = {}, failures = [] } = {}) {
  const [waves, posts, statuses, pending] = [[], [], [], []];
  const gated = (name, value) => async () => {
    await new Promise((resolve) => pending.push({ name, resolve }));
    if (failures.includes(name)) throw new Error(name);
    return name in values ? values[name] : value;
  };
  const claimable = (payload, subscription) => ({
    updateMany: async ({ data }) => { statuses.push(data.status); return { count: 1 }; },
    update: async ({ data }) => { statuses.push(data.status); return {}; },
    findFirst: async () => ({
      id: "delivery-1", subscriptionId: "sub-1", event: "comment.created", attemptCount: 0, payload,
      subscription: { active: true, agentId: "agent-1", projectId: 15, url: "https://receiver.example.test", secret: "fixture", ...subscription },
    }),
  });
  const prisma = {
    boardWebhookDelivery: claimable({ data: { task: { id: 42 } } }, { createdById: 6 }),
    agentWebhookDelivery: claimable({ projectId: 15, taskId: 42 }, { agent: { revokedAt: null, userId: 6 } }),
    project: { findFirst: gated("project", { id: 15 }) },
    task: { findFirst: gated("task", { id: 42 }) },
    boardWebhookAttempt: { create: gated("attempt", {}) },
    webhookSubscription: { update: gated("subscription", {}) },
    agentWebhookSubscription: { updateMany: async () => ({ count: 1 }) },
    $transaction: async (run) => run(prisma),
  };
  const postSignedWebhook = async (input) => { posts.push(input); return { ok, statusCode: ok ? 200 : 503, error: null, durationMs: 5 }; };
  const stubs = {
    "@/lib/prisma": { default: prisma },
    "@/lib/webhooks/credentialScope": { webhookCredentialAllows: gated("credential", true) },
    "@/lib/webhooks/signingKeyStore": { openWebhookSigningKey: (value) => value },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/mcp/webhooks/delivery": { postSignedWebhook },
    "./delivery": { postSignedWebhook },
    "./queue": { queueBoardWebhookDelivery: async () => {}, queueAgentWebhookDelivery: async () => {} },
  };
  const drain = async (promise) => {
    let outcome;
    promise.then((value) => { outcome = { value }; }, (error) => { outcome = { error: error.message }; });
    for (await settle(); !outcome; await settle()) {
      assert.ok(pending.length, "delivery stalled without a pending call");
      waves.push(pending.map(({ name }) => name).sort());
      pending.splice(0).forEach(({ resolve }) => resolve());
    }
    return outcome;
  };
  return {
    waves, posts, statuses,
    board: () => drain(loadModule("src/lib/mcp/webhooks/outboxDelivery.ts", stubs).deliverBoardWebhook("delivery-1")),
    agent: () => drain(loadModule("src/lib/agentWebhooks/delivery.ts", stubs).deliverAgentWebhook("delivery-1")),
  };
}

for (const [ok, status] of [[true, "delivered"], [false, "retrying"]]) {
  test(`board delivery overlaps its checks and its ${status} writes`, async () => {
    const h = harness({ ok });
    assert.equal((await h.board()).value.status, status);
    assert.deepEqual(h.waves, [["project"], ["credential", "task"], ["attempt", "subscription"]]);
    assert.equal(h.posts.length, 1);
  });
}

test("agent delivery overlaps credential, board and task checks", async () => {
  const h = harness();
  assert.equal((await h.agent()).value.status, "delivered");
  assert.deepEqual(h.waves, [["credential", "project", "task"]]);
});

for (const [kind, options] of [
  ["agent", { values: { credential: false } }],
  ["agent", { values: { project: null } }],
  ["agent", { values: { credential: false }, failures: ["project", "task"] }],
  ["board", { values: { task: null }, failures: ["credential"] }],
]) {
  test(`${kind} delivery cancels without posting for ${JSON.stringify(options)}`, async () => {
    const h = harness(options);
    assert.deepEqual(await h[kind](), { value: { status: "skipped" } });
    assert.equal(h.statuses.at(-1), "cancelled");
    assert.equal(h.posts.length, 0);
  });
}

for (const [kind, failures, ok] of [
  ["board", ["task", "credential"], true],
  ["board", ["attempt", "subscription"], true],
  ["board", ["attempt", "subscription"], false],
  ["agent", ["credential", "project", "task"], true],
  ["agent", ["project", "task"], true],
]) {
  test(`${kind} delivery (ok ${ok}) surfaces ${failures[0]} first of ${failures.join(", ")}`, async () => {
    assert.deepEqual(await harness({ failures, ok })[kind](), { error: failures[0] });
  });
}
