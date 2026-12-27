const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

process.env.JWT_SECRET = "htpr-10376-oauth-scope-test-secret-32-chars";
process.env.JWT_ISSUER = "hypertask";
const FLAG = "htpr-10376-lock-agent-oauth-scope";
const TEAM_FLAG = "htpr-6542-team-scoped-management-keys";
const AGENT_ID = "a9ced00e-1c88-4c9d-a5a4-497b5c494759";
const VERIFIER = "htpr-10376-code-verifier-with-sufficient-length";
const CHALLENGE = crypto.createHash("sha256").update(VERIFIER).digest("base64url");

test("/oauth/token locks authorization code in transaction so concurrent agent bind cannot mint a human token", async () => {
  let lockEnabled = true;
  const codeLocks = [], refreshCreates = [];
  const owner = { id: 6, email: "owner@example.test", uid: "firebase-owner" };
  let liveCode = null;
  const reset = () => {
    codeLocks.length = refreshCreates.length = 0;
    liveCode = { code: "race-code", client_id: "native-client", redirect_uri: "hypertask-native://oauth/callback", code_challenge: CHALLENGE, expires_at: new Date(Date.now() + 60_000), used: false, agent_id: null, devicePairingId: null, firebase_uid: owner.uid, user_id: owner.id, user: owner };
  };
  const agentRow = { mcpTokenJti: "gen-1", credentialTeamId: "team-a", credentialTeamAccessBinding: "owner:acct-a:3" };
  const teamRow = { id: "team-a", title: "Team A", googleAccount: { id: "acct-a", userId: owner.id }, managementKeyOwnerGeneration: 3, members: [] };
  const tx = {
    $queryRaw: async (strings, ...values) => {
      const sql = strings.join("?");
      if (sql.includes('"OAuthAuthorizationCode"')) { codeLocks.push({ sql, values }); return [{ agent_id: liveCode.agent_id, used: liveCode.used, expires_at: liveCode.expires_at, devicePairingId: liveCode.devicePairingId }]; }
      return [{ client_id: liveCode.client_id }];
    },
    agent: { findFirst: async () => agentRow }, team: { findFirst: async () => teamRow },
    oAuthAuthorizationCode: { updateMany: async () => (liveCode.used ? { count: 0 } : ((liveCode.used = true), { count: 1 })) },
    oAuthClient: { updateMany: async () => ({ count: 1 }) },
    oAuthRefreshToken: { create: async (args) => { refreshCreates.push(args); return args.data; } },
  };
  const prisma = {
    $transaction: async (run) => run(tx),
    oAuthAuthorizationCode: { findUnique: async () => { const snap = { ...liveCode }; liveCode.agent_id = AGENT_ID; return snap; } },
    oAuthClient: { findUnique: async () => ({ client_id: liveCode.client_id, client_name: "Native", grant_types: ["authorization_code", "refresh_token"] }) },
    agent: { findFirst: async () => agentRow }, team: { findFirst: async () => teamRow },
  };
  const flagsStub = { HTPR_6542_TEAM_SCOPED_MANAGEMENT_KEYS_FLAG: TEAM_FLAG, ...stubFlags({ [FLAG]: () => lockEnabled, [TEAM_FLAG]: true, "htpr-11126-oauth-input-cors": true }) };
  const auth = loadModule("src/lib/mcp/auth/verifyJwt.ts", { "@/lib/prisma": { default: prisma }, "@/lib/flags": flagsStub, "@/utils/controllers/logs/createLog": { default: async () => {} } });
  const { POST } = loadModule("src/app/oauth/token/route.ts", { "@/lib/prisma": { default: prisma }, "@/lib/flags": flagsStub, "@/lib/mcp/auth": auth, "@/lib/telemetry/activationOccurrences": { enqueueAgentConnection: async () => null }, "@/lib/telemetry/analyticsIntents": { processAnalyticsIntentSoon: () => {} } });
  const req = () => new NextRequest("https://app.hypertask.ai/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: "race-code", redirect_uri: "hypertask-native://oauth/callback", client_id: "native-client", code_verifier: VERIFIER }) });

  reset();
  const lockedRes = await POST(req());
  const lockedBody = await lockedRes.json();
  const decoded = jwt.decode(lockedBody.access_token);
  assert.equal(lockedRes.status, 200);
  assert.equal(codeLocks.length, 1);
  assert.match(codeLocks[0].sql, /FROM "OAuthAuthorizationCode"\s+WHERE "code" = \?\s+FOR UPDATE/);
  assert.equal(decoded.agentId, AGENT_ID);
  assert.equal(decoded.agentTokenGeneration, "gen-1");
  assert.equal(decoded.agentTeamId, "team-a");
  assert.equal(decoded.agentTeamAccessBinding, "owner:acct-a:3");
  assert.equal(lockedBody.refresh_token, undefined);
  assert.equal(lockedBody.expires_in, undefined);
  assert.equal(refreshCreates.length, 0);

  lockEnabled = false; reset();
  const legacyBody = await (await POST(req())).json();
  assert.equal(jwt.decode(legacyBody.access_token).agentId, undefined);
  assert.ok(legacyBody.refresh_token);
});

test("/api/oauth/authorization-code/agent rejects used or raced codes with 409 without rewriting agent_id", async () => {
  let lockEnabled = true, flipUsedOnRead = false;
  const row = { code: "c-1", user_id: 6, used: true, expires_at: new Date(Date.now() + 60_000), agent_id: "original-agent" };
  const updateCalls = [], updateManyCalls = [];
  const prisma = {
    oAuthAuthorizationCode: {
      findUnique: async () => { const snap = { ...row }; if (flipUsedOnRead) row.used = true; return snap; },
      update: async (args) => { updateCalls.push(args); row.agent_id = args.data.agent_id; return row; },
      updateMany: async (args) => { updateManyCalls.push(args); if (row.code === args.where.code && row.user_id === args.where.user_id && row.used === args.where.used && row.expires_at > args.where.expires_at.gt) { row.agent_id = args.data.agent_id; return { count: 1 }; } return { count: 0 }; },
    },
    agent: { findFirst: async () => ({ id: AGENT_ID }) },
  };
  const { POST } = loadModule("src/app/api/oauth/authorization-code/agent/route.ts", { "@/lib/prisma": { default: prisma }, "@/lib/flags": stubFlags({ [FLAG]: () => lockEnabled }), "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ user: { id: 6 } }) }, "next/headers": { cookies: async () => ({ get: () => undefined }) } });
  const call = (agentId) => POST(new NextRequest("https://app.hypertask.ai/api/oauth/authorization-code/agent", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "c-1", agentId }) }));

  assert.equal((await call(null)).status, 409);
  assert.equal(row.agent_id, "original-agent");
  assert.equal(updateCalls.length + updateManyCalls.length, 0);
  row.used = false; flipUsedOnRead = true;
  assert.equal((await call(null)).status, 409);
  assert.equal(row.agent_id, "original-agent");
  assert.equal(updateManyCalls.length, 1);
  assert.equal(updateManyCalls[0].where.used, false);
  assert.equal(updateManyCalls[0].where.user_id, 6);
  flipUsedOnRead = false; row.used = false;
  assert.equal((await call(AGENT_ID)).status, 200);
  assert.equal(row.agent_id, AGENT_ID);
  lockEnabled = false; row.used = true;
  assert.equal((await call(null)).status, 400);
});

test("PATCH /api/mcp/agents/:agentId preserves team scope and returns 403 when saved team grant is invalid", async () => {
  const minted = [];
  let teamGrantValid = true;
  let savedRow = { id: AGENT_ID, displayName: "Bot", photoURL: null, revokedAt: new Date("2026-08-01T00:00:00Z"), archivedAt: null, runtimeType: "EXTERNAL", mcpTokenHash: null, mcpTokenJti: null, credentialTeamId: "team-a", credentialTeamAccessBinding: "owner:acct-a:3" };
  const prisma = { agent: { findFirst: async () => ({ ...savedRow }), updateManyAndReturn: async ({ data }) => { savedRow = { ...savedRow, ...data }; return [{ ...savedRow }]; } }, user: { findUnique: async () => ({ email: "owner@example.test" }) } };
  const { handlePatchAgentRequest } = loadModule("src/lib/mcp/agents/lifecycleRequests.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/agentTeamScope": { resolveAgentTeamScope: async (_u, agent) => { if (!teamGrantValid) throw new Error("invalid"); return { teamId: agent.credentialTeamId, accessBinding: agent.credentialTeamAccessBinding }; } },
    "@/lib/agents/runtimeState": { clearAgentRuntimeSnapshot: async () => {} }, "@/lib/agents/visibility": { isVisibilityOnlyBody: () => false },
    "@/lib/flags": stubFlags({ "htpr-9364-agent-self-profile": false }),
    "@/lib/mcp/auth": { agentTokenCredentialFields: (t) => ({ mcpTokenHash: t ? `h:${t}` : null, mcpTokenJti: t ? `j:${t}` : null }), checkMcpRateLimit: async () => null, createMcpToken: (_u, _e, _x, agentId, scope) => { minted.push({ agentId, scope }); return `tok-${agentId}`; }, managementAgentTokenScope: () => undefined, validateMcpAuth: async () => ({ user: { id: 6, email: "owner@example.test" }, agentId: null }) },
    "@/lib/mcp/agents/delegatedAccess": { checkAgentBoardDelegation: async () => null }, "@/lib/mcp/managementPermissions": { hasManagementWritePermission: () => true },
    "@/lib/mcp/managementKeyTeamScope": { agentWithinTeamWhere: () => ({}) }, "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/utils/controllers/agents/boardMembers": { getAccessibleAgentBoard: async () => null }, "./updateBoards": { AgentBoardUpdateError: class extends Error {} }, "./agentPicture": {},
  });
  const patch = () => handlePatchAgentRequest(new NextRequest(`https://app.hypertask.ai/api/mcp/agents/${AGENT_ID}`, { method: "PATCH", body: JSON.stringify({ revoked: false }) }), AGENT_ID);
  teamGrantValid = false;
  assert.equal((await patch()).status, 403);
  assert.equal(minted.length, 0);
  assert.equal(savedRow.credentialTeamId, "team-a");
  assert.notEqual(savedRow.revokedAt, null);
  teamGrantValid = true;
  assert.equal((await patch()).status, 200);
  assert.deepEqual(minted, [{ agentId: AGENT_ID, scope: { teamId: "team-a", accessBinding: "owner:acct-a:3" } }]);
  assert.equal(savedRow.credentialTeamId, "team-a");
  assert.equal(savedRow.credentialTeamAccessBinding, "owner:acct-a:3");
});
