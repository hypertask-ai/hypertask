const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { fixture, ctx, NOW } = require("./htpr-7582-fixtures.cjs");

const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise((resolve) => setImmediate(resolve));

function agentDelivery(payload) {
  const started = [];
  const posts = [];
  const updates = [];
  const reads = [];
  const gates = { project: deferred(), task: deferred() };
  const prisma = {
    agentWebhookDelivery: {
      updateMany: async ({ data }) => { updates.push(data.status); return { count: 1 }; },
      findFirst: async (args) => {
        reads.push(args);
        return {
          id: "delivery-1", subscriptionId: "sub-1", event: "comment.mention", attemptCount: 0, payload,
          subscription: {
            active: true, agentId: "agent-1", projectId: 15, url: "https://receiver.example.test/hook", secret: "fixture",
            authHeaderName: null, authHeaderValue: null, agent: { revokedAt: null, userId: 6 },
          },
        };
      },
    },
    agentWebhookSubscription: { updateMany: async () => ({ count: 1 }) },
    project: { findFirst: async () => { started.push("project"); return gates.project.promise; } },
    task: { findFirst: async () => { started.push("task"); return gates.task.promise; } },
    $transaction: async (run) => run(prisma),
  };
  const { deliverAgentWebhook } = loadModule("src/lib/agentWebhooks/delivery.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/webhooks/credentialScope": { webhookCredentialAllows: async () => true },
    "@/lib/webhooks/signingKeyStore": { openWebhookSigningKey: (value) => value },
    "@/lib/mcp/webhooks/delivery": {
      postSignedWebhook: async (input) => { posts.push(input); return { ok: true, statusCode: 200, error: null }; },
    },
    "./queue": { queueAgentWebhookDelivery: async () => {} },
  });
  return { started, posts, updates, reads, gates, run: () => deliverAgentWebhook("delivery-1") };
}

test("agent webhook delivery joins its subscription and overlaps board and task checks", async () => {
  const h = agentDelivery({ projectId: 15, taskId: 42 });
  const pending = h.run();
  await settle();
  assert.equal(h.reads[0].relationLoadStrategy, "join");
  assert.deepEqual([...h.started].sort(), ["project", "task"]);
  assert.equal(h.posts.length, 0);
  h.gates.project.resolve({ id: 15 });
  h.gates.task.resolve({ id: 42 });
  assert.deepEqual(await pending, { status: "delivered", statusCode: 200 });
  assert.equal(h.posts.length, 1);
});

for (const [name, project, task] of [
  ["board", null, { id: 42 }],
  ["task", { id: 15 }, null],
]) {
  test(`agent webhook delivery is cancelled when the ${name} check fails`, async () => {
    const h = agentDelivery({ projectId: 15, taskId: 42 });
    h.gates.project.resolve(project);
    h.gates.task.resolve(task);
    assert.deepEqual(await h.run(), { status: "skipped" });
    assert.equal(h.updates.at(-1), "cancelled");
    assert.equal(h.posts.length, 0);
  });
}

test("agent webhook delivery refuses a non-numeric task id without querying", async () => {
  const h = agentDelivery({ projectId: 15, taskId: "42" });
  assert.deepEqual(await h.run(), { status: "skipped" });
  assert.deepEqual(h.started, []);
  assert.equal(h.updates.at(-1), "cancelled");
  assert.equal(h.posts.length, 0);
});

test("agent webhook delivery without a task only checks the board", async () => {
  const h = agentDelivery({ projectId: 15 });
  h.gates.project.resolve({ id: 15 });
  assert.deepEqual(await h.run(), { status: "delivered", statusCode: 200 });
  assert.deepEqual(h.started, ["project"]);
});

test("board webhook delivery joins its subscription", async () => {
  const reads = [];
  const prisma = {
    boardWebhookDelivery: {
      updateMany: async () => ({ count: 1 }),
      findFirst: async (args) => { reads.push(args); return null; },
    },
  };
  const { deliverBoardWebhook } = loadModule("src/lib/mcp/webhooks/outboxDelivery.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/webhooks/credentialScope": { webhookCredentialAllows: async () => true },
    "@/utils/controllers/projects/getAllIncludes": {},
    "./delivery": { postSignedWebhook: async () => ({ ok: true, statusCode: 200, error: null, durationMs: 1 }) },
    "./events": { BOARD_WEBHOOK_MAX_ATTEMPTS: 4, BOARD_WEBHOOK_RETRY_DELAYS_SECONDS: [0, 30, 300, 1800] },
    "./queue": { queueBoardWebhookDelivery: async () => {} },
  });
  assert.deepEqual(await deliverBoardWebhook("delivery-1"), { status: "skipped" });
  assert.equal(reads.length, 1);
  assert.equal(reads[0].relationLoadStrategy, "join");
  assert.deepEqual(reads[0].include, { subscription: true });
});

const customFields = (prisma) => loadModule("src/utils/controllers/customFields/index.ts", {
  "@/lib/prisma": { default: prisma },
  "@prisma/client": { CustomFieldType: {} },
});

test("getCustomFieldsForProject joins value counts and keeps its response shape", async () => {
  const reads = [];
  const { getCustomFieldsForProject } = customFields({
    customField: { findMany: async (args) => { reads.push(args); return [{ id: "a", name: "Size", _count: { values: 3 } }]; } },
  });
  assert.deepEqual(await getCustomFieldsForProject(15), [{ id: "a", name: "Size", valueCount: 3 }]);
  assert.equal(reads[0].relationLoadStrategy, "join");
});

function reorderHarness() {
  const rows = { a: { id: "a", name: "Size", ranking: "000001" }, b: { id: "b", name: "Cost", ranking: "000002" } };
  const calls = { reads: 0, updates: 0 };
  const tx = {
    customField: {
      findMany: async () => { calls.reads += 1; return Object.values(rows).map(({ id }) => ({ id })); },
      update: async ({ where, data }) => { calls.updates += 1; Object.assign(rows[where.id], data); return { ...rows[where.id] }; },
    },
  };
  return { calls, controller: customFields({ $transaction: async (run) => run(tx) }) };
}

test("reorderCustomFields returns the updated fields in order after one read", async () => {
  const { calls, controller } = reorderHarness();
  assert.deepEqual(await controller.reorderCustomFields(15, ["b", "a"]), [
    { id: "b", name: "Cost", ranking: "000001" },
    { id: "a", name: "Size", ranking: "000002" },
  ]);
  assert.deepEqual(calls, { reads: 1, updates: 2 });
});

test("reorderCustomFields rejects a repeated field before writing", async () => {
  const { calls, controller } = reorderHarness();
  await assert.rejects(controller.reorderCustomFields(15, ["a", "a"]), { name: "CustomFieldValidationError", field: "order" });
  assert.equal(calls.updates, 0);
});

function gate(target, method, name, started, hold) {
  const original = target[method];
  target[method] = async (args) => {
    started.push(name);
    await hold.promise;
    return original(args);
  };
}

test("creating a board access request joins agent boards and overlaps member and pending lookups", async () => {
  const f = fixture();
  const agentReads = [];
  const findAgent = f.db.agent.findUnique;
  f.db.agent.findUnique = async (args) => { agentReads.push(args); return findAgent(args); };
  const started = [];
  const hold = deferred();
  gate(f.db.member, "findFirst", "member", started, hold);
  gate(f.db.agentBoardAccessRequest, "findFirst", "pending", started, hold);
  const pending = f.create();
  await settle();
  await settle();
  assert.deepEqual([...started].sort(), ["member", "pending"]);
  hold.resolve();
  assert.equal((await pending).created, true);
  assert.equal(agentReads.length, 2);
  assert.ok(agentReads.every((args) => args.relationLoadStrategy === "join"));
});

test("an existing member still gets the already-member answer", async () => {
  const f = fixture();
  f.state.members.push({ id: 31, projectId: 15, agentId: "agent-1" });
  assert.deepEqual(await f.create(), { created: false, already_member: true });
  assert.equal(f.state.requests.length, 0);
  assert.equal(f.state.logs.at(-1).reason, "already_member");
});

test("checking a pending request overlaps the disabled marker and member lookups", async () => {
  const f = fixture();
  const { request } = await f.create();
  const started = [];
  const hold = deferred();
  gate(f.db.logs, "findFirst", "disabled", started, hold);
  gate(f.db.member, "findFirst", "member", started, hold);
  const pending = f.service.getBoardAccessRequest(ctx(), request.id, NOW);
  await settle();
  await settle();
  assert.deepEqual([...started].sort(), ["disabled", "member"]);
  hold.resolve();
  assert.equal((await pending).request.status, "pending");
});

test("a disabled marker still cancels a pending request", async () => {
  const f = fixture();
  const { request } = await f.create();
  f.state.disabledSince = true;
  const result = await f.service.getBoardAccessRequest(ctx(), request.id, NOW);
  assert.equal(result.request.status, "cancelled");
  assert.equal(result.request.resolutionReason, "feature_disabled");
});
