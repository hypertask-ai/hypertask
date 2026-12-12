const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");
const { fixture: deviceFixture } = require("./helpers/device-pairing.cjs");

const OWNER = 6;
const FLAG = "htpr-10265-agent-self-join";
const DEVICE_AGENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const MANAGEMENT_AGENT = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const MYBOARD_BOARD = 2, PECUNIA_BOARD = 7;

function matches(row, where) {
  return Boolean(row && where) && Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some((part) => matches(row, part));
    if (key === "AND") return value.every((part) => matches(row, part));
    const actual = row[key];
    if (value === null) return actual == null;
    if (typeof value !== "object") return actual === value;
    if ("not" in value) return value.not === null ? actual != null : actual !== value.not;
    if ("some" in value) return Array.isArray(actual) && actual.some((item) => matches(item, value.some));
    return matches(actual, value);
  });
}

const team = (id) => ({ id, googleAccount: { userId: OWNER }, members: [] });
const pairedAgent = (id, overrides = {}) => ({
  id, userId: OWNER, revokedAt: null, archivedAt: null, displayName: `agent ${id.slice(0, 4)}`,
  boardHomeTeamId: "team-myboard", crossTeamHomeTeamId: "team-myboard", crossTeamAccessGranted: false,
  credentialTeamId: "team-myboard", credentialTeamAccessBinding: "owner:acct-1:1", devicePairingId: null,
  members: [{ project: { teamId: "team-myboard" } }], ...overrides,
});

function harness({ expanded }) {
  const agents = [
    pairedAgent(DEVICE_AGENT, { devicePairingId: "pair-1" }),
    pairedAgent(MANAGEMENT_AGENT),
  ];
  const projects = [
    { id: MYBOARD_BOARD, status: "Normal", teamId: "team-myboard", ownerId: OWNER, members: [] },
    { id: PECUNIA_BOARD, status: "Normal", teamId: "team-pecunia", ownerId: OWNER, members: [] },
  ];
  const teams = { "team-myboard": team("team-myboard"), "team-pecunia": team("team-pecunia") };
  const tx = {
    agent: { findFirst: async ({ where }) => agents.find((row) => matches(row, where)) ?? null },
    project: {
      findFirst: async ({ where }) =>
        projects.map((row) => ({ ...row, team: teams[row.teamId] })).find((row) => matches(row, where)) ?? null,
    },
  };
  const flags = { isFeatureEnabled: async (key) => key === FLAG && expanded };
  const { allowAgentSelfJoin } = load("src/lib/mcp/agents/selfJoin.ts", {
    "@/lib/flags": flags,
    "@/lib/prisma": { default: {} },
  });
  return (agentId, projectIds) => allowAgentSelfJoin(tx, OWNER, agentId, projectIds);
}

test("a browser-approved device agent self-joins its human's other team while the flag is on", async () => {
  const selfJoin = harness({ expanded: true });
  assert.deepEqual(await selfJoin(DEVICE_AGENT, [PECUNIA_BOARD]), { ok: true });
  assert.deepEqual(await selfJoin(DEVICE_AGENT, [MYBOARD_BOARD, PECUNIA_BOARD]), { ok: true });
});

test("a team-scoped management-key agent stays pinned to its one team", async () => {
  const selfJoin = harness({ expanded: true });
  assert.deepEqual(await selfJoin(MANAGEMENT_AGENT, [PECUNIA_BOARD]), { ok: false, projectId: PECUNIA_BOARD });
  assert.deepEqual(await selfJoin(MANAGEMENT_AGENT, [MYBOARD_BOARD]), { ok: true });
});

test("flag off keeps the device agent pinned to its starter team", async () => {
  const selfJoin = harness({ expanded: false });
  assert.deepEqual(await selfJoin(DEVICE_AGENT, [PECUNIA_BOARD]), { ok: false, projectId: PECUNIA_BOARD });
  assert.deepEqual(await selfJoin(DEVICE_AGENT, [MYBOARD_BOARD]), { ok: false, projectId: MYBOARD_BOARD });
});

test("browser approval issues an unpinned agent and credential while the flag is on", async () => {
  const f = deviceFixture(), flow = await f.start();
  await f.claim(flow);
  assert.equal((await f.request("approve", { id: flow.id }, flow)).status, 200);
  assert.deepEqual(
    [f.state.agents[0].credentialTeamId, f.state.agents[0].credentialTeamAccessBinding, f.state.lastTeamScope],
    [null, null, undefined],
  );
  assert.equal(f.state.agents[0].devicePairingId, flow.id);
});
