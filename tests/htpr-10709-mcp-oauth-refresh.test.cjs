const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

process.env.JWT_SECRET = "htpr-10709-oauth-refresh-test-secret-32-chars";
process.env.JWT_ISSUER = "hypertask";
const LOCK_FLAG = "htpr-10376-lock-agent-oauth-scope";
const TEAM_FLAG = "htpr-6542-team-scoped-management-keys";
const REFRESH_FLAG = "htpr-10709-mcp-oauth-refresh";
const LOOPBACK = "http://127.0.0.1:33418/callback";
const MOBILE = "hypertask-native://oauth/callback";
const AGENT_ID = "a9ced00e-1c88-4c9d-a5a4-497b5c494759";
const VERIFIER = "htpr-10709-code-verifier-with-sufficient-length";
const CHALLENGE = crypto.createHash("sha256").update(VERIFIER).digest("base64url");
const HOUR = 60 * 60;
const NINETY_DAYS = 90 * 24 * HOUR;
const hash = (token) => crypto.createHash("sha256").update(token).digest("hex");

function harness({ redirectUri = LOOPBACK, grantTypes = ["authorization_code", "refresh_token"], agentId = null, lockedAgentId = agentId, refreshFlag = true, lockFlag = true } = {}) {
  const owner = { id: 6, email: "owner@example.test", uid: "firebase-owner", mcpTokensRevokedAt: null };
  const code = { code: "one-time-code", client_id: "mcp-client", redirect_uri: redirectUri, code_challenge: CHALLENGE, expires_at: new Date(Date.now() + 60_000), used: false, agent_id: agentId, devicePairingId: null, firebase_uid: owner.uid, user: owner };
  const rows = [], revokedJtis = [], connections = [];
  const agent = { findFirst: async () => ({ mcpTokenJti: "gen-1", credentialTeamId: null, credentialTeamAccessBinding: null }) };
  const tx = {
    $queryRaw: async (strings) => strings.join("?").includes('"OAuthAuthorizationCode"')
      ? [{ agent_id: lockedAgentId, used: code.used, expires_at: code.expires_at, devicePairingId: null }]
      : [{ client_id: code.client_id }],
    agent,
    user: { findUnique: async () => owner },
    oAuthClient: { updateMany: async () => ({ count: 1 }) },
    oAuthAuthorizationCode: { updateMany: async () => (code.used ? { count: 0 } : ((code.used = true), { count: 1 })) },
    oAuthRefreshToken: {
      create: async ({ data }) => { rows.push({ id: `row-${rows.length}`, revokedAt: null, replacedByHash: null, createdAt: new Date(), user: owner, ...data }); },
      findMany: async ({ where }) => rows.filter((row) => row.familyId === where.familyId && !row.revokedAt).map((row) => ({ ...row })),
      updateMany: async ({ where, data }) => {
        const matches = rows.filter((row) => !row.revokedAt && (where.id ? row.id === where.id : row.familyId === where.familyId));
        matches.forEach((row) => Object.assign(row, data));
        return { count: matches.length };
      },
    },
    revokedToken: { upsert: async ({ create }) => { revokedJtis.push(create.jti); } },
  };
  const prisma = {
    $transaction: async (run) => run(tx),
    agent,
    oAuthAuthorizationCode: { findUnique: async () => ({ ...code }) },
    oAuthClient: { findUnique: async () => ({ client_id: code.client_id, client_name: "Claude Code", grant_types: grantTypes }) },
    oAuthRefreshToken: { findUnique: async ({ where }) => rows.find((row) => row.tokenHash === where.tokenHash) ?? null },
  };
  const flags = { HTPR_6542_TEAM_SCOPED_MANAGEMENT_KEYS_FLAG: TEAM_FLAG, ...stubFlags({ [LOCK_FLAG]: lockFlag, [TEAM_FLAG]: true, [REFRESH_FLAG]: refreshFlag, "htpr-11126-oauth-input-cors": true }) };
  const auth = loadModule("src/lib/mcp/auth/verifyJwt.ts", { "@/lib/prisma": { default: prisma }, "@/lib/flags": flags, "@/utils/controllers/logs/createLog": { default: async () => {} } });
  const { POST } = loadModule("src/app/oauth/token/route.ts", {
    "@/lib/prisma": { default: prisma }, "@/lib/flags": flags, "@/lib/mcp/auth": auth,
    "@/lib/telemetry/activationOccurrences": { enqueueAgentConnection: async (_tx, userId, _token, transport, name) => { connections.push({ userId, transport, name }); return null; } },
    "@/lib/telemetry/analyticsIntents": { processAnalyticsIntentSoon: () => {} },
  });
  const post = async (fields) => {
    const response = await POST(new NextRequest("https://app.hypertask.ai/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: code.client_id, ...fields }) }));
    return { status: response.status, body: await response.json() };
  };
  return {
    rows, revokedJtis, connections,
    login: () => post({ grant_type: "authorization_code", code: code.code, redirect_uri: redirectUri, code_verifier: VERIFIER }),
    refresh: (token) => post({ grant_type: "refresh_token", refresh_token: token }),
  };
}

const lifetime = (token) => { const { exp, iat } = jwt.decode(token); return exp - iat; };

test("a loopback MCP client gets a 1-hour login that rotates, and a replay ends the whole family", async () => {
  const h = harness();
  const first = await h.login();
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.expires_in, HOUR);
  assert.equal(lifetime(first.body.access_token), HOUR);
  assert.match(first.body.refresh_token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(h.rows[0].tokenHash, hash(first.body.refresh_token));
  assert.deepEqual(h.connections, [{ userId: 6, transport: "mcp", name: "Claude Code" }]);

  const second = await h.refresh(first.body.refresh_token);
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.expires_in, HOUR);
  assert.equal(lifetime(second.body.access_token), HOUR);
  assert.notEqual(second.body.refresh_token, first.body.refresh_token);
  assert.equal(h.rows[1].familyId, h.rows[0].familyId);
  assert.deepEqual(h.revokedJtis, [jwt.decode(first.body.access_token).jti]);

  const replay = await h.refresh(first.body.refresh_token);
  assert.equal(replay.status, 400);
  assert.equal(replay.body.error, "invalid_grant");
  assert.equal(h.revokedJtis.at(-1), jwt.decode(second.body.access_token).jti);
  assert.equal((await h.refresh(second.body.refresh_token)).status, 400);
  assert.equal(h.rows.length, 2);
});

for (const redirectUri of [LOOPBACK, MOBILE]) {
  for (const [name, options] of [
    ["agent chosen before exchange", { agentId: AGENT_ID }],
    ["agent bound while the exchange is running", { agentId: null, lockedAgentId: AGENT_ID }],
    ["agent chosen with the older unlocked exchange", { agentId: AGENT_ID, lockFlag: false }],
  ]) {
    test(`an agent login never gets a refresh token: ${name} on ${redirectUri}`, async () => {
      const h = harness({ redirectUri, ...options });
      const { status, body } = await h.login();
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(jwt.decode(body.access_token).agentId, AGENT_ID);
      assert.equal(body.refresh_token, undefined);
      assert.equal(h.rows.length, 0);
      const escalation = await h.refresh(body.access_token);
      assert.equal(escalation.status, 400);
      assert.equal(escalation.body.error, "invalid_grant");
      assert.equal(escalation.body.access_token, undefined);
    });
  }
}

for (const [name, options] of [
  ["the client did not register refresh_token", { grantTypes: ["authorization_code"] }],
  ["the flag is off", { refreshFlag: false }],
  ["the agent scope lock is off", { lockFlag: false }],
]) {
  test(`an MCP client keeps its 90-day login when ${name}`, async () => {
    const h = harness(options);
    const { status, body } = await h.login();
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.expires_in, NINETY_DAYS);
    assert.equal(lifetime(body.access_token), NINETY_DAYS);
    assert.equal(body.refresh_token, undefined);
    assert.equal(h.rows.length, 0);
    assert.equal(h.connections.length, 1);
  });
}

test("the mobile app still gets a refresh token while the flag is off", async () => {
  const h = harness({ redirectUri: MOBILE, refreshFlag: false });
  const { body } = await h.login();
  assert.equal(body.expires_in, HOUR);
  assert.ok(body.refresh_token);
  assert.equal(h.connections.length, 0);
});

test("authorization-server metadata advertises refresh_token only when the flag is on for everyone", async (t) => {
  const redisUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  t.after(() => { if (redisUrl !== undefined) process.env.REDIS_URL = redisUrl; });
  let userLookups = 0;
  const METADATA_EVERYONE_FLAG = "htpr-11067-oauth-metadata-everyone";
  const grants = async (findUnique) => {
    const { GET } = loadModule("src/app/.well-known/oauth-authorization-server/route.ts", {
      "@/lib/prisma": { default: { featureFlag: { findUnique }, user: { findUnique: async () => { userLookups += 1; return { id: 6, email: "valentin.yeo@gmail.com" }; } } } },
    });
    return (await (await GET()).json()).grant_types_supported;
  };
  for (const mode of ["OFF", "OWNER_ONLY", "OWNER_AND_QA"]) {
    assert.deepEqual(await grants(async ({ where }) => (where.key === REFRESH_FLAG ? { mode } : null)), ["authorization_code"], mode);
  }
  assert.deepEqual(await grants(async () => null), ["authorization_code"]);
  assert.deepEqual(await grants(async ({ where }) => (where.key === REFRESH_FLAG ? { mode: "EVERYONE" } : null)), ["authorization_code", "refresh_token"]);
  assert.deepEqual(await grants(async () => { throw new Error("database unavailable"); }), ["authorization_code"]);
  assert.equal(userLookups, 0);
  assert.deepEqual(
    await grants(async ({ where }) => {
      if (where.key === METADATA_EVERYONE_FLAG) return { mode: "OFF" };
      if (where.key === REFRESH_FLAG) return { mode: "OWNER_AND_QA" };
      return null;
    }),
    ["authorization_code", "refresh_token"],
  );
});
