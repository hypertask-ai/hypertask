const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const USER_ID = 6;
const TEAM_ID = "team-1";
const AGENT_ID = "agent-1";
const AUTHORIZED_AT = "2026-02-04T05:06:07.000Z";

const agent = {
  id: AGENT_ID, displayName: "Agent One", visibility: "TEAM", photoURL: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"), revokedAt: null,
  crossTeamHomeTeamId: null, crossTeamAccessGranted: null, userId: USER_ID,
  mcpTokenJti: null, mcpTokenExpiresAt: null, permissions: null, runtimeType: "EXTERNAL",
  prompt: null, modelOptionId: null, heartbeatAt: null, byokApiKeys: [],
  members: [{ project: { id: 15, name: "board", teamId: TEAM_ID, title: "Board" } }],
};

async function listAgents() {
  const agentQueries = [];
  const codeQueries = [];
  const route = loadModule("src/app/api/agents/route.ts", {
    "@/lib/prisma": { default: {
      team: { findFirst: async () => ({ id: TEAM_ID }) },
      agent: { findMany: async (args) => { agentQueries.push(args); return [agent]; } },
      comment: { groupBy: async () => [] },
      oAuthAuthorizationCode: {
        findMany: async (args) => {
          codeQueries.push(args);
          return [{
            agent_id: AGENT_ID,
            createdAt: new Date(AUTHORIZED_AT),
            client: { client_id: "client-7", client_name: "Client Seven" },
          }];
        },
      },
    } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: USER_ID }) },
    "@/lib/flags": { ...stubFlags({}), isOwnerOrQaUserId: async () => false },
    "@/lib/agents/crossTeam": { crossTeamAgentsEnabled: async () => false, ownerTeamWhere: () => ({}) },
    "@/lib/agents/maskAgentProviderKey": { maskAgentProviderKey: () => null },
    "@/lib/mcp/auth": {},
    "@/utils/controllers/agents/boardMembers": {},
    "@/utils/controllers/agents/teamScope": { getAgentTeamId: () => TEAM_ID },
    "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: async () => true },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "@/utils/controllers/agents/ensureDefaultTeamAgent": {
      ensureDefaultTeamAgent: async () => null,
      lockTeamAgentSeed: async () => {},
    },
  });
  const response = await route.GET(
    new NextRequest(`https://example.invalid/api/agents?teamId=${TEAM_ID}`),
  );
  return { response, agentQueries, codeQueries };
}

test("listing agents joins their boards and provider keys", async () => {
  const { response, agentQueries } = await listAgents();
  assert.equal(response.status, 200);
  const { agents } = await response.json();
  assert.deepEqual(agents.map(({ id, boards }) => ({ id, boards })), [
    { id: AGENT_ID, boards: [{ id: 15, name: "Board" }] },
  ]);
  assert.equal(agentQueries.length, 1);
  assert.equal(agentQueries[0].relationLoadStrategy, "join");
});

test("the fallback authorization lookup joins the client and reads only used fields", async () => {
  const { response, codeQueries } = await listAgents();
  assert.equal(response.status, 200);
  const { agents } = await response.json();
  assert.deepEqual(agents[0].lastOAuthMcpClient, {
    clientId: "client-7",
    clientName: "Client Seven",
    lastAuthorizedAt: AUTHORIZED_AT,
  });
  assert.deepEqual(codeQueries, [{
    relationLoadStrategy: "join",
    where: { user_id: USER_ID, used: true, agent_id: { in: [AGENT_ID] } },
    select: {
      agent_id: true,
      createdAt: true,
      client: { select: { client_id: true, client_name: true } },
    },
    orderBy: { createdAt: "desc" },
    distinct: ["agent_id"],
  }]);
});
