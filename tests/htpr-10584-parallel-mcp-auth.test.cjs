const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const { NextRequest, NextResponse } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

process.env.JWT_SECRET = "htpr-10584-parallel-auth-secret-32-chars";
process.env.JWT_ISSUER = "hypertask";
const TEAM_FLAG = "htpr-6542-team-scoped-management-keys";
const PARALLEL_FLAG = "htpr-10584-parallel-mcp-auth";
const AGENT_ID = "0e8b3f7a-3c55-4a43-9d64-6f6a2b1f1c10";
const USER = { id: 7, email: "owner@example.test", displayName: "Owner", mcpTokensRevokedAt: null };

function harness({ user = USER, revoked = null, client = { client_id: "client-1" }, agent = null, agentError = null, gated = false, parallel = true } = {}) {
  const started = [], gates = [], agentWheres = [];
  let clock = 0;
  const settle = (name, value, error) => {
    started.push(name);
    const done = () => (error ? Promise.reject(error) : Promise.resolve(value));
    return gated ? new Promise((resolve) => gates.push(resolve)).then(done) : done();
  };
  const prisma = {
    user: { findUnique: async () => settle("user", user), findFirst: async () => settle("userByEmail", user) },
    oAuthClient: { findUnique: async () => settle("oauthClient", client) },
    revokedToken: { findFirst: async () => settle("revokedToken", revoked) },
    agent: {
      findFirst: async (args) => {
        agentWheres.push(args.where);
        return settle("agent", agent && (args.where.revokedAt === null && agent.revokedAt ? null : agent), agentError);
      },
    },
  };
  const auth = loadModule("src/lib/mcp/auth/verifyJwt.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": {
      HTPR_6542_TEAM_SCOPED_MANAGEMENT_KEYS_FLAG: TEAM_FLAG,
      HTPR_10584_PARALLEL_MCP_AUTH_FLAG: PARALLEL_FLAG,
      isFeatureEnabled: async (key) => {
        if (key !== PARALLEL_FLAG) return false;
        if (parallel instanceof Error) throw parallel;
        return parallel;
      },
    },
    "@/lib/mcp/managementKeyTeamScope": { agentWithinTeamWhere: () => ({}), getManagementKeyTeam: async () => null },
    "@/utils/controllers/logs/createLog": { default: async () => {} },
  }, { globals: { performance: { now: () => ++clock } } });
  const errors = loadModule("src/lib/mcp/auth/mcpAuthErrors.ts", {
    "next/server": { NextRequest, NextResponse },
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/managementPermissions": { hasDataPermission: () => true },
    "./verifyJwt": auth,
    "./session": { extractBearerToken: (header) => header?.slice(7) ?? null, isManagementKeyToken: () => false, validateManagementApiKey: async () => null },
  });
  const release = () => gates.splice(0).forEach((open) => open());
  const classify = (token, snapshot) =>
    errors.classifyMcpAuthFailure(new NextRequest("https://app.hypertask.ai/api/mcp/projects", { headers: { Authorization: `Bearer ${token}` } }), prisma, snapshot);
  return { auth, started, agentWheres, release, classify };
}

function agentToken(overrides = {}) {
  const { auth } = harness();
  const token = auth.createMcpToken(USER.id, USER.email, undefined, AGENT_ID);
  const row = { id: AGENT_ID, displayName: "Bot", ...auth.agentTokenCredentialFields(token), devicePairingId: null, issuedDevicePairing: null, runtimeGeneration: 3, credentialTeamId: null, credentialTeamAccessBinding: null, permissions: { role: "read" }, revokedAt: null, ...overrides };
  return { token, row };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("user JWT issues user and revokedToken reads before either resolves", async () => {
  const h = harness({ gated: true });
  const pending = h.auth.validateJwtToken(h.auth.createMcpToken(USER.id, USER.email));
  await tick();
  assert.deepEqual(h.started.sort(), ["revokedToken", "user"]);
  h.release();
  const ctx = await pending;
  assert.deepEqual(ctx.user, { id: USER.id, email: USER.email, displayName: "Owner" });
  assert.equal(ctx.agentId, null);
});

test("agent JWT issues user, revokedToken and agent reads before any resolves, timed as one batch", async () => {
  const { token, row } = agentToken();
  const h = harness({ gated: true, agent: row });
  const timings = {};
  const pending = h.auth.validateJwtToken(token, { timings });
  await tick();
  assert.deepEqual(h.started.sort(), ["agent", "revokedToken", "user"]);
  h.release();
  const ctx = await pending;
  assert.deepEqual(h.agentWheres, [{ id: AGENT_ID, userId: USER.id, revokedAt: null }]);
  assert.deepEqual([ctx.agentId, ctx.agentRole, ctx.agentRuntimeGeneration, ctx.agentTokenGeneration], [AGENT_ID, "read", 3, row.mcpTokenJti]);
  assert.equal(timings.dbMs, 1);
});

for (const parallel of [false, new Error("flag store down")]) {
  test(`agent JWT reads one at a time when the flag is ${parallel ? "unreadable" : "off"}`, async () => {
    const { token, row } = agentToken();
    const h = harness({ gated: true, agent: row, parallel });
    const timings = {};
    const pending = h.auth.validateJwtToken(token, { timings });
    for (const expected of [["user"], ["user", "revokedToken"], ["user", "revokedToken", "agent"]]) {
      await tick();
      assert.deepEqual(h.started, expected);
      h.release();
    }
    const ctx = await pending;
    assert.deepEqual([ctx.user.id, ctx.agentId, ctx.agentTokenGeneration], [USER.id, AGENT_ID, row.mcpTokenJti]);
    assert.equal(timings.dbMs, 3);
  });
}

test("OAuth JWT reads the client in the same batch", async () => {
  const h = harness({ gated: true });
  const pending = h.auth.validateJwtToken(h.auth.createOAuthToken("subject", USER.id, USER.email, "client-1"));
  await tick();
  assert.deepEqual(h.started.sort(), ["oauthClient", "revokedToken", "user"]);
  h.release();
  assert.equal((await pending).user.id, USER.id);
});

test("email-only legacy JWT still resolves the user by email", async () => {
  const h = harness();
  const token = jwt.sign({ sub: "OWNER@example.test" }, process.env.JWT_SECRET, { issuer: "hypertask", audience: "mcp-api" });
  assert.equal((await h.auth.validateJwtToken(token)).user.id, USER.id);
  assert.deepEqual(h.started, ["userByEmail", "revokedToken"]);
});

test("team-bound agent JWT never reads the agent before the team gate passes", async () => {
  const h = harness();
  const token = h.auth.createMcpToken(USER.id, USER.email, undefined, AGENT_ID, { teamId: "team-a", accessBinding: "owner:acct:1" });
  assert.equal(await h.auth.validateJwtToken(token), null);
  assert.deepEqual(h.started.sort(), ["revokedToken", "user"]);
});

const refusals = [
  ["revoked token", () => ({ ...agentToken(), opts: { revoked: { jti: "gone" } } }), ["verifiedJwt", "user", "revokedToken"], "token_revoked"],
  ["missing user", () => ({ ...agentToken(), opts: { user: null } }), ["verifiedJwt", "user"], "invalid_token"],
  ["revoked agent", () => agentToken({ revokedAt: new Date() }), ["verifiedJwt", "user", "revokedToken"], "agent_revoked"],
  ["rotated agent", () => agentToken({ mcpTokenJti: "newer-generation" }), ["verifiedJwt", "user", "revokedToken", "agent"], "agent_token_superseded"],
  ["mismatched agent hash", () => agentToken({ mcpTokenHash: "0".repeat(64) }), ["verifiedJwt", "user", "revokedToken", "agent"], "invalid_token"],
  ["revoked token while the agent read fails", () => ({ ...agentToken(), opts: { revoked: { jti: "gone" }, agentError: new Error("db down") } }), ["verifiedJwt", "user", "revokedToken"], "token_revoked"],
];

for (const [name, setup, keys, reason] of refusals) for (const parallel of [true, false]) {
  test(`refuses ${name} with the same snapshot and reason (flag ${parallel ? "on" : "off"})`, async () => {
    const { token, row, opts } = setup();
    const h = harness({ agent: row, parallel, ...opts });
    const snapshot = {};
    assert.equal(await h.auth.validateJwtToken(token, { failureSnapshot: snapshot }), null);
    assert.deepEqual(Object.keys(snapshot), keys);
    if (snapshot.agent) assert.deepEqual(snapshot.agent, { id: AGENT_ID, mcpTokenJti: row.mcpTokenJti, revokedAt: null });
    assert.equal(await h.classify(token, snapshot), reason);
  });
}
