const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const engines = [
  { name: "board", file: "src/lib/mcp/webhooks/outboxDelivery.ts", table: "boardWebhookDelivery", deliver: "deliverBoardWebhook" },
  { name: "agent", file: "src/lib/agentWebhooks/delivery.ts", table: "agentWebhookDelivery", deliver: "deliverAgentWebhook" },
];

function deliveryHarness({ file, table, deliver }, checkAccess) {
  const row = {
    id: "delivery-1", subscriptionId: "sub-1", event: "webhook.test", payload: {}, payloadBody: null,
    status: "pending", attemptCount: 0, processingAt: null, nextAttemptAt: new Date(0), error: null,
    subscription: {
      active: true, agentId: "agent-1", projectId: null, createdById: 6, authHeaderName: null, authHeaderValue: null,
      url: "https://receiver.example.test/hook", secret: "fixture", agent: { revokedAt: null, userId: 6 },
    },
  };
  const posts = [];
  const queued = [];
  const heldBy = (claimedAt) => row.processingAt?.getTime() === claimedAt.getTime();
  const subscriptions = { update: async () => ({}), updateMany: async () => ({ count: 1 }) };
  const prisma = {
    [table]: {
      updateMany: async ({ where, data }) => {
        if (where.processingAt instanceof Date && !heldBy(where.processingAt)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      update: async ({ data }) => Object.assign(row, data),
      findFirst: async () => ({ ...row }),
    },
    boardWebhookAttempt: { create: async ({ data }) => data },
    webhookSubscription: subscriptions,
    agentWebhookSubscription: subscriptions,
    $transaction: async (run) => run(prisma),
  };
  const sender = {
    postSignedWebhook: async (input) => {
      posts.push(input);
      return { ok: true, statusCode: 200, error: null, durationMs: 1 };
    },
  };
  const enqueue = async (...args) => { queued.push(args); };
  const engine = loadModule(file, {
    "@/lib/prisma": { default: prisma },
    "@/lib/webhooks/credentialScope": { webhookCredentialAllows: () => checkAccess(row) },
    "@/lib/webhooks/signingKeyStore": { openWebhookSigningKey: (value) => value },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/mcp/webhooks/delivery": sender,
    "./delivery": sender,
    "./queue": { queueBoardWebhookDelivery: enqueue, queueAgentWebhookDelivery: enqueue },
  });
  return { row, posts, queued, run: () => engine[deliver](row.id) };
}

for (const engine of engines) {
  test(`${engine.name}: a database outage during the access check retries, then delivers`, async (context) => {
    context.mock.method(console, "warn", () => {});
    let databaseUp = false;
    const h = deliveryHarness(engine, async () => {
      if (!databaseUp) throw new Error("database timeout");
      return true;
    });

    assert.deepEqual(await h.run(), { status: "retrying", statusCode: null, error: "Access check was unavailable" });
    assert.equal(h.row.status, "retrying");
    assert.equal(h.row.processingAt, null);
    assert.equal(h.row.attemptCount, 1);
    assert.equal(h.posts.length, 0);
    assert.equal(h.queued.length, 1);

    databaseUp = true;
    assert.deepEqual(await h.run(), { status: "delivered", statusCode: 200 });
    assert.equal(h.posts.length, 1);
  });

  test(`${engine.name}: a refused access check still cancels without a post or a retry`, async () => {
    const h = deliveryHarness(engine, async () => false);
    assert.deepEqual(await h.run(), { status: "skipped" });
    assert.equal(h.row.status, "cancelled");
    assert.equal(h.row.processingAt, null);
    assert.equal(h.posts.length, 0);
    assert.equal(h.queued.length, 0);
  });

  for (const [outcome, finish] of [
    ["refused", () => false],
    ["interrupted", () => { throw new Error("database timeout"); }],
  ]) {
    test(`${engine.name}: a stale worker whose check is ${outcome} leaves the newer claim alone`, async (context) => {
      context.mock.method(console, "warn", () => {});
      const newerClaim = new Date(Date.now() + 600_000);
      const h = deliveryHarness(engine, async (row) => {
        row.processingAt = newerClaim;
        return finish();
      });
      assert.deepEqual(await h.run(), { status: "skipped" });
      assert.equal(h.row.status, "processing");
      assert.equal(h.row.processingAt, newerClaim);
      assert.equal(h.row.attemptCount, 0);
      assert.equal(h.queued.length, 0);
    });
  }
}

const TEAM = { id: "team-a", accessBinding: "owner:account-a:0" };
const TEST_EVENT = { event: "webhook.test", projectId: 15 };

function credentialCheck({ findTeam = async () => TEAM, findAgent, findProject = async () => ({ id: 15 }) } = {}) {
  const agent = {
    userId: 6, revokedAt: null, archivedAt: null, crossTeamHomeTeamId: null,
    credentialTeamId: TEAM.id, credentialTeamAccessBinding: TEAM.accessBinding,
  };
  const db = {
    agent: { findUnique: findAgent ?? (async () => agent) },
    project: { findFirst: findProject },
  };
  const { webhookCredentialAllows } = loadModule("src/lib/webhooks/credentialScope.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/mcp/managementKeyTeamScope": { getManagementKeyTeam: findTeam },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  });
  return (payload = TEST_EVENT, target = { projectId: 15 }) => webhookCredentialAllows("agent-1", payload, target);
}

test("the credential check allows a live grant", async () => {
  assert.equal(await credentialCheck()(), true);
});

for (const lookup of ["findAgent", "findTeam", "findProject"]) {
  test(`the credential check reports a failed ${lookup} instead of refusing access`, async () => {
    const outage = new Error("database timeout");
    const check = credentialCheck({ [lookup]: async () => { throw outage; } });
    await assert.rejects(check(), (error) => error === outage);
  });
}

for (const [name, team] of [
  ["removed", null],
  ["replaced", { ...TEAM, accessBinding: "owner:account-a:1" }],
]) {
  test(`the credential check refuses a ${name} team grant`, async () => {
    assert.equal(await credentialCheck({ findTeam: async () => team })(), false);
  });
}

test("the credential check refuses unreadable payloads and impossible ids without querying", async () => {
  const check = credentialCheck({ findProject: async () => assert.fail("must not query") });
  assert.equal(await check("{not json"), false);
  assert.equal(await check({ event: "webhook.test", projectId: 3_000_000_000 }, { projectId: 3_000_000_000 }), false);
});
