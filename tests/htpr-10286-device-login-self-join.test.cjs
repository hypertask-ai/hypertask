const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");
const { fixture } = require("./helpers/device-pairing.cjs");

const FLAG = "htpr-10265-agent-self-join", OWNER = 6, STRANGER = 7;
const PAIRED = "pair-1", AGENT = "agent-device-1";
const MYBOARD_TEAM = "team-myboard", PECUNIA_TEAM = "team-pecunia", FOREIGN_TEAM = "team-foreign";
const MYBOARD = 1, PECUNIA = 2, FOREIGN = 3;

function matches(row, where) {
  return Boolean(row && where) && Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some((part) => matches(row, part));
    const actual = row[key];
    if (value === null) return actual == null;
    if (typeof value !== "object") return actual === value;
    if ("not" in value) return value.not === null ? actual != null : actual !== value.not;
    if ("some" in value) return Array.isArray(actual) && actual.some((item) => matches(item, value.some));
    return matches(actual, value);
  });
}

function selfJoin(agentFields, projectId = PECUNIA, { expanded = true } = {}) {
  const team = (userId) => ({ googleAccount: { userId }, members: [] });
  const teams = { [MYBOARD_TEAM]: team(OWNER), [PECUNIA_TEAM]: team(OWNER), [FOREIGN_TEAM]: team(STRANGER) };
  const boards = [[MYBOARD, MYBOARD_TEAM, OWNER], [PECUNIA, PECUNIA_TEAM, OWNER], [FOREIGN, FOREIGN_TEAM, STRANGER]]
    .map(([id, teamId, ownerId]) => ({ id, teamId, ownerId, status: "Normal", members: [], team: teams[teamId] }));
  const agent = {
    id: AGENT, userId: OWNER, revokedAt: null, archivedAt: null, boardHomeTeamId: MYBOARD_TEAM,
    credentialTeamId: null, credentialTeamAccessBinding: null, members: [], ...agentFields,
  };
  const tx = {
    agent: { findFirst: async ({ where }) => matches(agent, where) ? agent : null },
    project: { findFirst: async ({ where }) => boards.find((row) => matches(row, where)) ?? null },
  };
  const { allowAgentSelfJoin } = load("src/lib/mcp/agents/selfJoin.ts", {
    "@/lib/flags": { isFeatureEnabled: async (key) => key === FLAG && expanded },
    "@/lib/agents/crossTeam": { ownerTeamWhere: (userId) => ({ OR: [{ googleAccount: { userId } }, { members: { some: { userId, status: "Accepted" } } }] }) },
  });
  return allowAgentSelfJoin(tx, OWNER, AGENT, [projectId]);
}

test("flag on: a device-paired agent joins its human's board in another team", async () => {
  assert.deepEqual(await selfJoin({ devicePairingId: PAIRED, credentialTeamId: MYBOARD_TEAM }), { ok: true });
  assert.deepEqual(await selfJoin({ devicePairingId: PAIRED, credentialTeamId: MYBOARD_TEAM }, MYBOARD), { ok: true });
});

test("flag on: a management-key agent with no device pairing stays locked to its team", async () => {
  assert.deepEqual(await selfJoin({ devicePairingId: null, credentialTeamId: MYBOARD_TEAM }), { ok: false, projectId: PECUNIA });
  assert.deepEqual(await selfJoin({ devicePairingId: null, credentialTeamId: MYBOARD_TEAM }, MYBOARD), { ok: true });
});

test("flag on: a device-paired agent still cannot join a board its human cannot open", async () => {
  assert.deepEqual(await selfJoin({ devicePairingId: PAIRED, credentialTeamId: MYBOARD_TEAM }, FOREIGN), { ok: false, projectId: FOREIGN });
});

test("flag off: a device-paired agent keeps today's team lock", async () => {
  assert.deepEqual(await selfJoin({ devicePairingId: PAIRED, credentialTeamId: MYBOARD_TEAM }, PECUNIA, { expanded: false }), { ok: false, projectId: PECUNIA });
  assert.deepEqual(await selfJoin({ devicePairingId: PAIRED, credentialTeamId: MYBOARD_TEAM }, MYBOARD, { expanded: false }), { ok: false, projectId: MYBOARD });
});

test("flag on: browser approval creates a device-paired agent with no team credential", async () => {
  const f = fixture();
  const flow = await f.approved();
  const agent = f.state.agents[0];
  assert.deepEqual([agent.devicePairingId, agent.credentialTeamId, agent.credentialTeamAccessBinding], [flow.id, null, null]);
  assert.equal(f.state.lastTeamScope, undefined);
  assert.deepEqual([agent.boardHomeTeamId, agent.crossTeamHomeTeamId], [f.state.teams[0].id, f.state.teams[0].id]);
});
