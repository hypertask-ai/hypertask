const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const AGENT_ID = "agent-a";
const USER_ID = 6;
const KEY = { agentId: AGENT_ID, userId: USER_ID, provider: "openrouter" };
const ENABLED_KEY_LOOKUP = {
  where: { agentId: AGENT_ID, enabled: true, ciphertext: { not: null } },
  select: { id: true },
};

function harness({ enabledKey, runtimeType = "NATIVE" }) {
  const lookups = [];
  const visibilityWrites = [];
  const tx = {
    agent: {
      findFirst: async () => ({ id: AGENT_ID, runtimeType, visibility: "TEAM" }),
      update: async ({ data }) => {
        visibilityWrites.push(data.visibility);
        return { id: AGENT_ID };
      },
      updateMany: async ({ data }) => {
        visibilityWrites.push(data.visibility);
        return { count: 1 };
      },
    },
    agentByokApiKey: {
      findFirst: async (query) => {
        lookups.push(query);
        return enabledKey;
      },
      upsert: async () => ({ id: "key-a" }),
      deleteMany: async () => ({ count: 1 }),
    },
    $executeRawUnsafe: async () => 0,
  };
  const visibility = loadModule("src/lib/agents/visibility.ts", {
    "@/lib/prisma": { default: {} },
  });
  return { lookups, tx, visibility, visibilityWrites };
}

const keyChanges = [
  {
    name: "disabling a provider key",
    run: (visibility, tx) =>
      visibility.upsertOwnedAgentProviderKeyInTransaction(tx, {
        ...KEY,
        ciphertext: "sealed",
        enabled: false,
      }),
  },
  {
    name: "deleting a provider key",
    run: (visibility, tx) =>
      visibility.deleteOwnedAgentProviderKeyInTransaction(tx, KEY),
  },
];

for (const { name, run } of keyChanges) {
  test(`${name} keeps the agent shared when one enabled key id is found`, async () => {
    const { lookups, tx, visibility, visibilityWrites } = harness({
      enabledKey: { id: "key-b" },
    });
    assert.deepEqual(await run(visibility, tx), {
      ok: true,
      visibility: "TEAM",
      visibilityChanged: false,
    });
    assert.deepEqual(lookups, [ENABLED_KEY_LOOKUP]);
    assert.deepEqual(visibilityWrites, []);
  });

  test(`${name} makes the agent private when no enabled key is found`, async () => {
    const { lookups, tx, visibility, visibilityWrites } = harness({ enabledKey: null });
    assert.deepEqual(await run(visibility, tx), {
      ok: true,
      visibility: "PRIVATE",
      visibilityChanged: true,
    });
    assert.deepEqual(lookups, [ENABLED_KEY_LOOKUP]);
    assert.deepEqual(visibilityWrites, ["PRIVATE"]);
  });
}

test("sharing a native agent warns only when no enabled key is found", async () => {
  const withoutKey = harness({ enabledKey: null });
  assert.deepEqual(
    await withoutKey.visibility.setOwnedAgentVisibilityInTransaction(
      withoutKey.tx, AGENT_ID, USER_ID, "TEAM",
    ),
    { ok: true, visibility: "TEAM", warning: "team-uses-owner-plan" },
  );
  assert.deepEqual(withoutKey.lookups, [ENABLED_KEY_LOOKUP]);

  const withKey = harness({ enabledKey: { id: "key-b" } });
  assert.deepEqual(
    await withKey.visibility.setOwnedAgentVisibilityInTransaction(
      withKey.tx, AGENT_ID, USER_ID, "TEAM",
    ),
    { ok: true, visibility: "TEAM" },
  );
  assert.deepEqual(withKey.lookups, [ENABLED_KEY_LOOKUP]);
});

test("making an agent private or sharing an external agent skips the key lookup", async () => {
  for (const [runtimeType, next] of [["NATIVE", "PRIVATE"], ["EXTERNAL", "TEAM"]]) {
    const { lookups, tx, visibility } = harness({ enabledKey: null, runtimeType });
    assert.deepEqual(
      await visibility.setOwnedAgentVisibilityInTransaction(tx, AGENT_ID, USER_ID, next),
      { ok: true, visibility: next },
    );
    assert.deepEqual(lookups, []);
  }
});
