const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));
const waitFor = async (check) => { for (let i = 0; i < 100 && !check(); i += 1) await settle(); };
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const agent = {
  id: "agent-1", displayName: "Agent One", visibility: "TEAM", photoURL: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"), revokedAt: null, crossTeamHomeTeamId: null, crossTeamAccessGranted: null,
  userId: 6, mcpTokenJti: null, mcpTokenExpiresAt: null, permissions: null, runtimeType: "EXTERNAL",
  prompt: null, modelOptionId: null, heartbeatAt: null, byokApiKeys: [], members: [],
};
const expected = {
  lastPostedAt: "2026-02-03T04:05:06.000Z",
  lastOAuthMcpClient: { clientId: "client-7", clientName: "Client Seven", lastAuthorizedAt: "2026-02-04T05:06:07.000Z" },
};

function agentsHarness({ raw }) {
  const calls = { raw: [], groupBy: 0, findMany: 0 };
  const gates = raw ? [deferred(), deferred()] : [];
  const prisma = {
    team: { findFirst: async () => ({ id: "team-1" }) },
    agent: { findMany: async () => [agent] },
    comment: {
      groupBy: async () => {
        calls.groupBy += 1;
        return [{ agentId: "agent-1", _max: { createdAt: new Date(expected.lastPostedAt) } }];
      },
    },
    oAuthAuthorizationCode: {
      findMany: async () => {
        calls.findMany += 1;
        return [{ agent_id: "agent-1", client: { client_id: "client-7", client_name: "Client Seven" }, createdAt: new Date(expected.lastOAuthMcpClient.lastAuthorizedAt) }];
      },
    },
  };
  if (raw) {
    prisma.$queryRaw = (strings, ...values) => {
      const gate = gates[calls.raw.length];
      calls.raw.push({ sql: strings.join(" ? "), values, gate });
      return gate.promise;
    };
  }
  const route = loadModule("src/app/api/agents/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/flags": { ...stubFlags({}), isOwnerOrQaUserId: async () => true },
    "@/lib/agents/crossTeam": { crossTeamAgentsEnabled: async () => false, ownerTeamWhere: () => ({}) },
    "@/lib/agents/maskAgentProviderKey": { maskAgentProviderKey: () => null },
    "@/lib/mcp/auth": {}, "@/utils/controllers/agents/boardMembers": {},
    "@/utils/controllers/agents/teamScope": { getAgentTeamId: () => "team-1" },
    "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: async () => true },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "@/utils/controllers/agents/ensureDefaultTeamAgent": {
      ensureDefaultTeamAgent: async () => ({ id: "agent-1", created: false }),
      lockTeamAgentSeed: async () => {},
    },
  });
  return { route, calls, gates };
}

const request = () => new NextRequest("https://app.hypertask.ai/api/agents?teamId=team-1");

test("HTPR-10494: agents GET runs parallel lateral top-1 lookups when raw queries exist", async () => {
  const harness = agentsHarness({ raw: true });
  const pending = harness.route.GET(request());
  await waitFor(() => harness.calls.raw.length === 2);
  assert.equal(harness.calls.raw.length, 2);
  assert.equal(harness.calls.groupBy, 0);
  assert.equal(harness.calls.findMany, 0);
  const commentQuery = harness.calls.raw.find((call) => /FROM "Comment"/.test(call.sql));
  const oauthQuery = harness.calls.raw.find((call) => /FROM "OAuthAuthorizationCode"/.test(call.sql));
  assert.match(commentQuery.sql, /CROSS JOIN LATERAL[\s\S]*ORDER BY c\."createdAt" DESC[\s\S]*LIMIT 1/);
  assert.match(oauthQuery.sql, /CROSS JOIN LATERAL[\s\S]*ORDER BY code\."createdAt" DESC[\s\S]*LIMIT 1/);
  assert.equal(commentQuery.values.includes("team-1"), true);
  assert.equal(oauthQuery.values.includes(6), true);
  commentQuery.gate.resolve([{ agentId: "agent-1", createdAt: new Date(expected.lastPostedAt) }]);
  oauthQuery.gate.resolve([{
    agent_id: "agent-1", client_id: "client-7", client_name: "Client Seven",
    createdAt: expected.lastOAuthMcpClient.lastAuthorizedAt,
  }]);
  const response = await pending;
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.agents[0].lastPostedAt, expected.lastPostedAt);
  assert.deepEqual(body.agents[0].lastOAuthMcpClient, expected.lastOAuthMcpClient);
});

test("HTPR-10494: agents GET keeps the Prisma fallback without raw query support", async () => {
  const harness = agentsHarness({ raw: false });
  const response = await harness.route.GET(request());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(harness.calls.groupBy, 1);
  assert.equal(harness.calls.findMany, 1);
  assert.equal(body.agents[0].lastPostedAt, expected.lastPostedAt);
  assert.deepEqual(body.agents[0].lastOAuthMcpClient, expected.lastOAuthMcpClient);
});
