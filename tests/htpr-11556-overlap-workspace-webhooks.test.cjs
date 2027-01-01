const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 6;
const TEAM_ID = "team-1";
const HOOK_ID = "hook-1";
const target = { userId: USER_ID, teamId: TEAM_ID, id: HOOK_ID };
const ownerQuery = {
  where: { id: TEAM_ID, googleAccount: { userId: USER_ID } },
  select: { id: true },
};
const subscriptionQuery = {
  where: {
    id: HOOK_ID,
    OR: [{ teamId: TEAM_ID, projectId: null }, { project: { teamId: TEAM_ID } }],
  },
  select: { id: true, active: true, projectId: true },
};

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function setup({
  owner = async () => ({ id: TEAM_ID }),
  subscription = async () => ({ id: HOOK_ID, active: true, projectId: 15 }),
} = {}) {
  const calls = [];
  const record = (name, respond) => async (query) => {
    calls.push({ name, query });
    return respond(query);
  };
  const tx = {
    $executeRaw: async () => 1,
    webhookSubscription: {
      count: async () => 0,
      create: record("create", ({ data }) => ({
        id: HOOK_ID,
        projectId: null,
        active: true,
        createdAt: new Date("2027-01-01T00:00:00.000Z"),
        lastDeliveryAt: null,
        lastDeliveryOk: null,
        project: null,
        createdBy: { displayName: "Owner" },
        ...data,
      })),
    },
  };
  const service = loadModule("src/lib/mcp/webhooks/workspaceManagement.ts", {
    "@/lib/prisma": {
      default: {
        $transaction: async (run) => run(tx),
        team: { findFirst: record("owner", owner) },
        webhookSubscription: {
          findFirst: record("subscription", subscription),
          update: record("update", () => ({ id: HOOK_ID })),
          delete: record("delete", () => ({ id: HOOK_ID })),
        },
      },
    },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/webhooks/signingKeyStore": {
      sealWebhookSigningKey: (secret) => `sealed:${secret}`,
      webhookSigningKeyHint: () => "whsec_…test",
    },
    "./ssrfGuard": { assertSafeWebhookTarget: async () => ({ ok: true }) },
    "./outbox": {
      createBoardWebhookTestDelivery: record("testDelivery", () => "delivery-1"),
      retryBoardWebhookDelivery: record("retryDelivery", () => "delivery-2"),
    },
  });
  return { calls, service };
}

const operations = {
  setWorkspaceWebhookActive: { ...target, active: false },
  rotateWorkspaceWebhookSecret: target,
  testWorkspaceWebhook: target,
  retryWorkspaceWebhook: { ...target, deliveryId: "delivery-1", idempotencyKey: "retry-1" },
  deleteWorkspaceWebhook: target,
};

test("the endpoint lookup starts while the owner lookup is still pending", async () => {
  const owner = Promise.withResolvers();
  const { calls, service } = setup({ owner: () => owner.promise });

  const pending = service.setWorkspaceWebhookActive(operations.setWorkspaceWebhookActive);
  await nextTurn();
  const started = [...calls];
  owner.resolve({ id: TEAM_ID });

  assert.deepEqual(await pending, { success: true });
  assert.deepEqual(started, [
    { name: "owner", query: ownerQuery },
    { name: "subscription", query: subscriptionQuery },
  ]);
});

for (const [name, input] of Object.entries(operations)) {
  test(`${name} answers 403 before 404 when a non-owner names a missing endpoint`, async () => {
    const owner = Promise.withResolvers();
    const { calls, service } = setup({
      owner: () => owner.promise,
      subscription: async () => null,
    });

    const rejected = assert.rejects(service[name](input), {
      status: 403,
      message: "Only the team owner can manage workspace webhooks",
    });
    await nextTurn();
    owner.resolve(null);

    await rejected;
    assert.deepEqual(calls.map((call) => call.name), ["owner", "subscription"]);
  });

  test(`${name} refuses a non-owner even when the endpoint exists`, async () => {
    const { calls, service } = setup({ owner: async () => null });

    await assert.rejects(service[name](input), { status: 403 });
    await nextTurn();
    assert.deepEqual(calls.map((call) => call.name), ["owner", "subscription"]);
  });

  test(`${name} answers 404 when the owner names a missing endpoint`, async () => {
    const { calls, service } = setup({ subscription: async () => null });

    await assert.rejects(service[name](input), { status: 404, message: "Endpoint not found" });
    assert.deepEqual(calls.map((call) => call.name), ["owner", "subscription"]);
  });
}

test("changing the active state returns only the endpoint id", async () => {
  const { calls, service } = setup();

  await service.setWorkspaceWebhookActive({ ...target, active: false });

  assert.deepEqual(calls.at(-1), {
    name: "update",
    query: { where: { id: HOOK_ID }, data: { active: false }, select: { id: true } },
  });
});

test("rotating the secret returns only the endpoint id from the write", async () => {
  const { calls, service } = setup();

  const rotated = await service.rotateWorkspaceWebhookSecret(target);

  assert.match(rotated.secret, /^whsec_[a-f0-9]{48}$/);
  assert.deepEqual(calls.at(-1), {
    name: "update",
    query: {
      where: { id: HOOK_ID },
      data: { secret: `sealed:${rotated.secret}` },
      select: { id: true },
    },
  });
});

test("sending a test delivery keeps the endpoint's board", async () => {
  const { calls, service } = setup();

  assert.deepEqual(await service.testWorkspaceWebhook(target), {
    success: true,
    deliveryId: "delivery-1",
  });
  assert.deepEqual(calls.at(-1), {
    name: "testDelivery",
    query: { subscriptionId: HOOK_ID, projectId: 15 },
  });
});

test("creating an endpoint joins its board and creator", async () => {
  const { calls, service } = setup();

  const created = await service.createWorkspaceWebhook({
    userId: USER_ID,
    teamId: TEAM_ID,
    projectId: null,
    url: "https://hooks.example.test",
    events: ["task.created"],
  });

  assert.equal(created.success, true);
  const { query } = calls.find((call) => call.name === "create");
  assert.equal(query.relationLoadStrategy, "join");
  assert.deepEqual(query.include, {
    project: { select: { id: true, title: true, name: true } },
    createdBy: { select: { displayName: true } },
  });
});
