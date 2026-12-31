const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const OWNER = 6;
const HOME = "team-home";
const EXPANDED = "htpr-10265-agent-self-join";
const JOIN = "htpr-9625-agents-join-boards";

function harness({ expanded = false, joinEnabled = true, allowed = [], batch = true, flags } = {}) {
  const calls = { agent: [], findFirst: [], findMany: [] };
  const project = {
    findFirst: async (args) => {
      calls.findFirst.push(args);
      return allowed.includes(args.where.id) ? { id: args.where.id } : null;
    },
  };
  if (batch) {
    project.findMany = async (args) => {
      calls.findMany.push(args);
      return allowed.filter((id) => args.where.id.in.includes(id)).map((id) => ({ id }));
    };
  }
  const tx = {
    agent: {
      findFirst: async (args) => {
        calls.agent.push(args);
        return {
          boardHomeTeamId: HOME, credentialTeamId: HOME, credentialTeamAccessBinding: "owner:acct:1",
          devicePairingId: null, issuedDevicePairing: null, members: [],
        };
      },
    },
    project,
  };
  const { allowAgentSelfJoin } = loadModule("src/lib/mcp/agents/selfJoin.ts", {
    "@/lib/prisma": { default: {} },
    "@/lib/flags": stubFlags(flags ?? {
      "htpr-10265-agent-self-join": expanded,
      "htpr-9625-agents-join-boards": joinEnabled,
    }),
  });
  return { calls, join: (projectIds) => allowAgentSelfJoin(tx, OWNER, "agent-1", projectIds) };
}

for (const expanded of [true, false]) {
  const label = expanded ? "expanded" : "home-team";

  test(`${label} multi-board self-join checks every board in one team-pinned query`, async () => {
    const { calls, join } = harness({ expanded, allowed: [2, 7, 9] });
    assert.deepEqual(await join([9, 2, 7, 2]), { ok: true });
    assert.equal(calls.agent.length, 1);
    assert.equal(calls.agent[0].relationLoadStrategy, "join");
    assert.equal(calls.findFirst.length, 0);
    assert.equal(calls.findMany.length, 1);
    const { where } = calls.findMany[0];
    assert.deepEqual(where.id, { in: [9, 2, 7] });
    assert.equal(where.status, "Normal");
    assert.equal(where.teamId, HOME);
    assert.equal("team" in where, expanded);
    assert.deepEqual(where.OR, [
      { ownerId: OWNER },
      { members: { some: { userId: OWNER, status: "Accepted", agentId: null, role: "Admin" } } },
    ]);
  });

  test(`${label} self-join refuses the first missing board in request order`, async () => {
    const { join } = harness({ expanded, allowed: [2] });
    assert.deepEqual(await join([2, 9, 7]), { ok: false, projectId: 9 });
    assert.deepEqual(await join([7, 2, 9]), { ok: false, projectId: 7 });
  });

  test(`${label} self-join falls back to findFirst when findMany is absent`, async () => {
    const { calls, join } = harness({ expanded, allowed: [2], batch: false });
    assert.deepEqual(await join([2, 9, 7]), { ok: false, projectId: 9 });
    assert.deepEqual(calls.findFirst.map(({ where }) => where.id), [2, 9]);
  });

  test(`${label} single-board self-join keeps the findFirst read`, async () => {
    const { calls, join } = harness({ expanded, allowed: [2] });
    assert.deepEqual(await join([2]), { ok: true });
    assert.equal(calls.findFirst.length, 1);
    assert.equal(calls.findMany.length, 0);
  });
}

test("both flag checks start together and both off refuses before any read", async () => {
  const started = [];
  const release = {};
  const gate = (key) => {
    started.push(key);
    return new Promise((resolve) => { release[key] = resolve; });
  };
  const { calls, join } = harness({
    flags: { "htpr-10265-agent-self-join": gate, "htpr-9625-agents-join-boards": gate },
  });
  const pending = join([9, 2]);
  await new Promise((resolve) => setImmediate(resolve));
  const overlapped = [...started];
  for (const key of [EXPANDED, JOIN]) release[key]?.(false);
  assert.deepEqual(overlapped, [EXPANDED, JOIN]);
  assert.deepEqual(await pending, { ok: false, projectId: 9 });
  assert.equal(calls.agent.length, 0);
});
