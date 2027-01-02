const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const ID_ONLY = { id: true };
const KEY = { agentId: "agent-a", userId: 6, provider: "openrouter" };
const MADE_PRIVATE = {
  where: { id: "agent-a" },
  data: { visibility: "PRIVATE" },
  select: ID_ONLY,
};

function harness({ enabledKeys }) {
  const calls = { upserts: [], updates: [], removals: [] };
  const tx = {
    agent: {
      findFirst: async () => ({ id: "agent-a", visibility: "TEAM" }),
      update: async (query) => {
        calls.updates.push(query);
        return { id: query.where.id };
      },
    },
    agentByokApiKey: {
      findFirst: async () => (enabledKeys > 0 ? { id: "key-a" } : null),
      upsert: async (query) => {
        calls.upserts.push(query);
        return { id: "key-a" };
      },
      deleteMany: async (query) => {
        calls.removals.push(query);
        return { count: 1 };
      },
    },
  };
  const visibility = loadModule("src/lib/agents/visibility.ts", {
    "@/lib/prisma": { default: {} },
  });
  return { calls, tx, visibility };
}

test("saving an enabled key returns only the key id and keeps the agent shared", async () => {
  const { calls, tx, visibility } = harness({ enabledKeys: 1 });
  const result = await visibility.upsertOwnedAgentProviderKeyInTransaction(tx, {
    ...KEY, ciphertext: "sealed", enabled: true,
  });
  assert.deepEqual(result, { ok: true, visibility: "TEAM", visibilityChanged: false });
  assert.deepEqual(calls.upserts, [{
    where: { agentId_provider: { agentId: "agent-a", provider: "openrouter" } },
    create: { agentId: "agent-a", provider: "openrouter", ciphertext: "sealed", enabled: true },
    update: { ciphertext: "sealed", enabled: true },
    select: ID_ONLY,
  }]);
  assert.deepEqual(calls.updates, []);
});

test("disabling the last key makes the agent private and returns only ids", async () => {
  const { calls, tx, visibility } = harness({ enabledKeys: 0 });
  const result = await visibility.upsertOwnedAgentProviderKeyInTransaction(tx, {
    ...KEY, ciphertext: "sealed", enabled: false,
  });
  assert.deepEqual(result, { ok: true, visibility: "PRIVATE", visibilityChanged: true });
  assert.equal(calls.upserts.length, 1);
  assert.deepEqual(calls.upserts[0].select, ID_ONLY);
  assert.deepEqual(calls.updates, [MADE_PRIVATE]);
});

test("removing the last key makes the agent private and returns only the agent id", async () => {
  const { calls, tx, visibility } = harness({ enabledKeys: 0 });
  const result = await visibility.deleteOwnedAgentProviderKeyInTransaction(tx, KEY);
  assert.deepEqual(result, { ok: true, visibility: "PRIVATE", visibilityChanged: true });
  assert.deepEqual(calls.removals, [{ where: { agentId: "agent-a", provider: "openrouter" } }]);
  assert.deepEqual(calls.updates, [MADE_PRIVATE]);
});

test("removing one of several keys leaves the agent shared", async () => {
  const { calls, tx, visibility } = harness({ enabledKeys: 1 });
  const result = await visibility.deleteOwnedAgentProviderKeyInTransaction(tx, KEY);
  assert.deepEqual(result, { ok: true, visibility: "TEAM", visibilityChanged: false });
  assert.equal(calls.removals.length, 1);
  assert.deepEqual(calls.updates, []);
});
