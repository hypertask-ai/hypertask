const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const LOCKED = { success: false, error: "Agent tokens cannot claim or change manager names" };
const unusedModules = Object.fromEntries([
  "@/lib/flags", "@/lib/auth/agentTeamScope", "@/lib/aiModelOptions", "@/lib/nativeAgent/modelPin", "@/lib/agentRuns/cleanup",
  "@/lib/agents/boardAccess", "@/lib/agents/crossTeam", "@/lib/agents/poolScope", "@/lib/agents/runtimeState", "@/lib/agents/visibility",
  "@/lib/agents/working", "@/lib/mcp/agents/ownedAgents", "@/utils/controllers/agents/changeTeamAgentRole", "@/utils/controllers/agents/teamScope",
  "@/utils/controllers/projects/getAllIncludes", "@/utils/controllers/teams/hasTeamMembershipAccess",
].map((name) => [name, {}]));

async function send(method, { agentId, currentName = "Runner 2", ...body }) {
  const target = { id: "target-agent", userId: 6, displayName: currentName, runtimeType: "EXTERNAL", permissions: {}, createdAt: new Date(), revokedAt: null, archivedAt: null };
  const writes = [];
  const write = async ({ data }) => { writes.push(data); return { ...target, ...data }; };
  const db = {
    agent: { findFirst: async () => target, create: write, update: write },
    member: { create: async () => ({}) },
    user: { findUnique: async () => ({ email: "owner@example.com" }) },
    $transaction: async (run) => run(db),
  };
  const route = loadModule(method === "POST" ? "src/app/api/agents/route.ts" : "src/app/api/agents/[agentId]/route.ts", {
    ...unusedModules,
    "@/lib/prisma": { default: db },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6, agentId }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/mcp/auth": { createMcpToken: () => "token", agentTokenCredentialFields: () => ({}) },
    "@/lib/agents/ownedSlugs": { ownedAgentSlugs: async () => new Map() },
    "@/lib/agents/slug": { looksLikeAgentId: () => true },
    "@/utils/controllers/agents/boardMembers": { getAccessibleAgentBoard: async () => ({ id: 15, teamId: "team", name: "Board", title: null }) },
    "@/utils/controllers/agents/ensureDefaultTeamAgent": { lockTeamAgentSeed: async () => {} },
  });
  const request = new NextRequest("https://app.hypertask.ai/api/agents", { method, body: JSON.stringify(body) });
  const response = await route[method](request, { params: Promise.resolve({ agentId: target.id }) });
  return { status: response.status, body: await response.json(), writes };
}

for (const [method, status, cases] of [
  ["PATCH", 200, [["Runner 2", "HT Product Lead"], ["Runner 2", "  Chief Of Staff  "], ["Runner 2", "INFRA MANAGER"], ["HT Product Lead", "Runner 2"], ["HT Finance", "Mini Boss CEO"]]],
  ["POST", 201, [[undefined, "HT Product Lead"], [undefined, "  HT Design Lead  "], [undefined, "Mini Boss CEO"]]],
]) test(`${method} lets only a person use manager names, and an agent use ordinary ones`, async () => {
  for (const [currentName, displayName] of cases) {
    assert.deepEqual(await send(method, { agentId: "runner", currentName, displayName, projectId: 15, ...(method === "PATCH" && { archived: true }) }), { status: 403, body: LOCKED, writes: [] }, displayName);
    const person = await send(method, { currentName, displayName, projectId: 15 });
    assert.deepEqual([person.status, person.body.agent.displayName], [status, displayName.trim()]);
  }
  const ordinary = await send(method, { agentId: "runner", displayName: "Runner 3", projectId: 15 });
  assert.deepEqual([ordinary.status, ordinary.body.agent.displayName], [status, "Runner 3"]);
});
