const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const OWNER_ID = 6;
const LOCKED = { success: false, error: "Agent tokens cannot claim or change manager names" };

function harness({ agentId, currentName = "Runner 2" }) {
  const target = { id: "target-agent", userId: OWNER_ID, displayName: currentName, runtimeType: "EXTERNAL", permissions: {}, createdAt: new Date(), revokedAt: null, archivedAt: null };
  const writes = [];
  const db = {
    agent: {
      findFirst: async () => ({ ...target }),
      create: async ({ data }) => { writes.push(data); return { ...target, ...data, id: "new-agent" }; },
      update: async ({ data }) => { writes.push(data); return { ...target, ...data }; },
    },
    member: { create: async () => ({}) },
    user: { findUnique: async () => ({ email: "owner@example.com" }) },
    $transaction: async (run) => run(db),
  };
  const stubs = {
    "@/lib/prisma": { default: db },
    "@/lib/flags": { ...stubFlags({}), isOwnerOrQaUserId: async () => false },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: OWNER_ID, agentId }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/auth/agentTeamScope": {},
    "@/lib/mcp/auth": { createMcpToken: () => "token", agentTokenCredentialFields: () => ({}) },
    "@/lib/aiModelOptions": {},
    "@/lib/nativeAgent/modelPin": { UNPINNABLE_MODEL_OPTION_IDS: new Set() },
    "@/lib/agentRuns/cleanup": {},
    "@/lib/agents/boardAccess": {},
    "@/lib/agents/crossTeam": {},
    "@/lib/agents/ownedSlugs": { ownedAgentSlugs: async () => new Map(), resolveOwnedAgent: async () => null },
    "@/lib/agents/poolScope": {},
    "@/lib/agents/runtimeState": {},
    "@/lib/agents/slug": { looksLikeAgentId: () => true },
    "@/lib/agents/visibility": {},
    "@/lib/agents/working": {},
    "@/lib/mcp/agents/ownedAgents": {},
    "@/utils/controllers/agents/boardMembers": { getAccessibleAgentBoard: async () => ({ id: 15, teamId: "team", name: "Board", title: null }) },
    "@/utils/controllers/agents/changeTeamAgentRole": {},
    "@/utils/controllers/agents/ensureDefaultTeamAgent": { lockTeamAgentSeed: async () => {} },
    "@/utils/controllers/agents/teamScope": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/teams/hasTeamMembershipAccess": {},
  };
  const call = async (file, method, url, body, context) => {
    const route = loadModule(file, stubs);
    const response = await route[method](new NextRequest(url, { method, body: JSON.stringify(body) }), context);
    return { status: response.status, body: await response.json() };
  };
  return {
    writes,
    rename: (body) => call("src/app/api/agents/[agentId]/route.ts", "PATCH", "https://app.hypertask.ai/api/agents/target-agent", body, { params: Promise.resolve({ agentId: "target-agent" }) }),
    create: (displayName) => call("src/app/api/agents/route.ts", "POST", "https://app.hypertask.ai/api/agents", { displayName, projectId: 15 }),
  };
}

for (const [currentName, displayName] of [
  ["Runner 2", "HT Product Lead"], ["Runner 2", "  Chief Of Staff  "], ["Runner 2", "INFRA MANAGER"],
  ["HT Product Lead", "Runner 2"], ["HT Finance", "Mini Boss CEO"],
]) {
  test(`an agent cannot rename an agent from "${currentName}" to "${displayName}"`, async () => {
    const h = harness({ agentId: "runner", currentName });
    assert.deepEqual(await h.rename({ displayName, archived: true }), { status: 403, body: LOCKED });
    assert.deepEqual(h.writes, []);
  });

  test(`a person can rename an agent from "${currentName}" to "${displayName}"`, async () => {
    const h = harness({ currentName });
    const response = await h.rename({ displayName });
    assert.deepEqual([response.status, response.body.agent.displayName], [200, displayName.trim()]);
  });
}

test("an agent still renames an agent between ordinary names", async () => {
  const h = harness({ agentId: "runner" });
  const response = await h.rename({ displayName: "Runner 3" });
  assert.deepEqual([response.status, response.body.agent.displayName], [200, "Runner 3"]);
});

for (const displayName of ["HT Product Lead", "  HT Design Lead  ", "Mini Boss CEO"]) {
  test(`only a person can create an agent named "${displayName}"`, async () => {
    const runner = harness({ agentId: "runner" });
    assert.deepEqual(await runner.create(displayName), { status: 403, body: LOCKED });
    assert.deepEqual(runner.writes, []);

    const response = await harness({}).create(displayName);
    assert.deepEqual([response.status, response.body.agent.displayName], [201, displayName.trim()]);
  });
}

test("an agent still creates an agent with an ordinary name", async () => {
  const response = await harness({ agentId: "runner" }).create("Runner 3");
  assert.deepEqual([response.status, response.body.agent.displayName], [201, "Runner 3"]);
});
