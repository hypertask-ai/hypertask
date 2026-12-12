const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");
const { fixture: deviceFixture, CLAIMANT, SECRET } = require("./helpers/device-pairing.cjs");
const { fixture: scopeFixture } = require("./helpers/agent-board-scope.cjs");

process.env.JWT_SECRET = "fixture";
process.env.JWT_ISSUER = "hypertask";

const OWNER = 6;
const FLAG = "htpr-10265-agent-self-join";
const UNPIN = "htpr-10287-device-login-unpin";
const TEAM_SCOPED = "htpr-6542-team-scoped-management-keys";
const DEVICE_AGENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const CONNECTED_AGENT = "99999999-9999-4999-8999-999999999999";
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
  issuedDevicePairing: null,
  members: [{ project: { teamId: "team-myboard" } }], ...overrides,
});

function harness({ expanded, unpinned = expanded }) {
  const agents = [
    pairedAgent(DEVICE_AGENT, { devicePairingId: "pair-1" }),
    pairedAgent(CONNECTED_AGENT, { issuedDevicePairing: { id: "dp-1" } }),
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
  const flags = { isFeatureEnabled: async (key) => key === FLAG ? expanded : key === UNPIN ? unpinned : false };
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

test("an already-connected browser-logged agent keeps self-joining after its pairing id is cleared", async () => {
  const selfJoin = harness({ expanded: true });
  assert.deepEqual(await selfJoin(CONNECTED_AGENT, [PECUNIA_BOARD]), { ok: true });
  assert.deepEqual(await selfJoin(CONNECTED_AGENT, [MYBOARD_BOARD, PECUNIA_BOARD]), { ok: true });
});

test("unpin off keeps an already-connected device agent pinned while self-join is on", async () => {
  const selfJoin = harness({ expanded: true, unpinned: false });
  assert.deepEqual(await selfJoin(CONNECTED_AGENT, [PECUNIA_BOARD]), { ok: false, projectId: PECUNIA_BOARD });
});

test("flag off keeps the device agent pinned to its starter team", async () => {
  const selfJoin = harness({ expanded: false });
  assert.deepEqual(await selfJoin(DEVICE_AGENT, [PECUNIA_BOARD]), { ok: false, projectId: PECUNIA_BOARD });
  assert.deepEqual(await selfJoin(DEVICE_AGENT, [MYBOARD_BOARD]), { ok: false, projectId: MYBOARD_BOARD });
});

test("browser approval issues an unpinned agent and credential while the unpin flag is on", async () => {
  const f = deviceFixture(), flow = await f.start();
  f.state.flagsOff.add(FLAG);
  await f.claim(flow);
  assert.equal((await f.request("approve", { id: flow.id }, flow)).status, 200);
  assert.deepEqual(
    [f.state.agents[0].credentialTeamId, f.state.agents[0].credentialTeamAccessBinding, f.state.lastTeamScope],
    [null, null, undefined],
  );
  assert.equal(f.state.agents[0].devicePairingId, flow.id);
});

test("cleanup keeps a connected pairing so device provenance survives", async () => {
  const f = deviceFixture();
  const flow = await f.approved();
  assert.equal((await f.request("token", { id: flow.id, claimant: CLAIMANT, verifier: SECRET })).status, 200);
  await f.domain.acknowledgeDevicePairing(f.state.agents[0].id, f.state.flows[0].tokenGeneration);
  assert.equal(f.state.flows[0].state, "CONNECTED");
  f.state.flows[0].expiresAt = new Date(Date.now() - 2 * 86_400_000);
  const result = await f.load("src/lib/auth/devicePairingCleanup.ts").cleanupDevicePairings();
  assert.equal(result.removed, 0);
  assert.equal(f.state.flows[0].agentId, f.state.agents[0].id);
});

function authHarness({ unpinned, paired = true }) {
  const f = scopeFixture();
  Object.assign(f.agent, {
    devicePairingId: null,
    issuedDevicePairing: paired ? { id: "dp-1" } : null,
    credentialTeamId: "team-a",
    credentialTeamAccessBinding: "owner:account-a:0",
    members: [{ project: { teamId: "team-a" } }, { project: { teamId: "team-b" } }],
  });
  f.prisma.team.findFirst = async () => ({ id: "team-a", title: "A", googleAccount: { id: "account-a", userId: f.user.id }, managementKeyOwnerGeneration: 0, members: [] });
  const auth = f.load("src/lib/mcp/auth/verifyJwt.ts", {
    "@/lib/flags": {
      HTPR_6542_TEAM_SCOPED_MANAGEMENT_KEYS_FLAG: TEAM_SCOPED,
      isFeatureEnabled: async (key) => key === UNPIN ? unpinned : key === TEAM_SCOPED,
    },
  });
  const token = auth.createMcpToken(f.user.id, f.user.email, undefined, f.agent.id, { teamId: "team-a", accessBinding: "owner:account-a:0" });
  Object.assign(f.agent, auth.agentTokenCredentialFields(token));
  return { f, auth, token };
}

test("verifyJwt admits a cross-team device agent and drops its team scope", async () => {
  const { f, auth, token } = authHarness({ unpinned: true });
  const ctx = await auth.validateJwtToken(token);
  assert.equal(ctx.agentId, f.agent.id);
  assert.equal(ctx.teamScope, null);
});

test("verifyJwt keeps rejecting expanded lookups while the unpin flag is off", async () => {
  const { auth, token } = authHarness({ unpinned: false });
  assert.equal(await auth.validateJwtToken(token), null);
});

test("verifyJwt still locks a cross-team management key to its one team", async () => {
  const { auth, token } = authHarness({ unpinned: true, paired: false });
  assert.equal(await auth.validateJwtToken(token), null);
  const single = authHarness({ unpinned: true, paired: false });
  single.f.agent.members = [{ project: { teamId: "team-a" } }];
  assert.deepEqual((await single.auth.validateJwtToken(single.token)).teamScope, { teamId: "team-a", accessBinding: "owner:account-a:0" });
});
