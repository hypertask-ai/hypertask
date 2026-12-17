const test = require("node:test"); const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs"); const { stubFlags } = require("./helpers/flags.cjs");
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
const settle = () => new Promise((resolve) => setImmediate(resolve));
async function waitFor(check, count) { for (let i = 0; i < 20 && check().length < count; i += 1) await settle(); }

test("members getAll overlaps wave 1 and wave 2 reads with joins and keeps the response shape", async () => {
  const started = []; const calls = {};
  const w1 = { members: deferred(), boardAgents: deferred(), invites: deferred(), team: deferred(), project: deferred() };
  const w2 = { teamOwner: deferred(), teamMembers: deferred() };
  const prisma = {
    member: { findMany: (args) => { const key = args.where.agentId === null ? "members" : "boardAgents"; started.push(key); calls[key] = args; return w1[key].promise; } },
    invite: { findMany: (args) => { started.push("invites"); calls.invites = args; return w1.invites.promise; } },
    team: { findUnique: (args) => { started.push("team"); calls.team = args; return w1.team.promise; } },
    project: { findUnique: (args) => { started.push("project"); calls.project = args; return w1.project.promise; } },
    user: { findUnique: (args) => { started.push("teamOwner"); calls.teamOwner = args; return w2.teamOwner.promise; } },
    member_Team: { findMany: (args) => { started.push("teamMembers"); calls.teamMembers = args; return w2.teamMembers.promise; } },
  };
  const { default: membersGetAll } = loadModule("src/utils/controllers/members/getAll.ts", {
    "@/lib/prisma": { default: prisma }, "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
  });
  const pending = membersGetAll("15", { id: 6 }, true, "team-1");
  await waitFor(() => started, 5);
  assert.deepEqual([...started].sort(), ["boardAgents", "invites", "members", "project", "team"]);
  for (const key of ["members", "boardAgents", "team"]) assert.equal(calls[key].relationLoadStrategy, "join");
  assert.equal(Object.hasOwn(calls.boardAgents.include, "user"), false); assert.deepEqual(calls.project.select, { ownerId: true });
  w1.members.resolve([{ id: 1, userId: 6, user: { email: "a@example.test" } }]);
  w1.boardAgents.resolve([{ id: 2, agent: { id: "agent-1", displayName: "Helper" } }]);
  w1.invites.resolve([{ emails: ["a@example.test", "b@example.test"] }]);
  w1.team.resolve({ googleAccount: { userId: 8 } }); w1.project.resolve({ ownerId: 9 });
  await waitFor(() => started, 7);
  assert.deepEqual([...started].slice(5).sort(), ["teamMembers", "teamOwner"]); assert.equal(calls.teamMembers.relationLoadStrategy, "join");
  w2.teamOwner.resolve({ id: 8, email: "owner@example.test" });
  w2.teamMembers.resolve([{ id: 3, userId: 10, user: { email: "c@example.test" } }]);
  const result = await pending;
  assert.equal(result.status, 200); assert.deepEqual(Object.keys(result.json).sort(), ["boardAgents", "emailsInvited", "members", "teamMembers"]);
  assert.deepEqual(result.json.members.map((row) => row.id), [1]); assert.deepEqual(result.json.boardAgents.map((row) => row.id), ["agent-1"]);
  assert.deepEqual(result.json.emailsInvited, ["b@example.test"]); assert.deepEqual(result.json.teamMembers.map((row) => row.id), [3, -1]);
});

test("agents GET overlaps setup and post reads, avoids lateral joins, and keeps the response shape", async () => {
  const started = []; const calls = {};
  const d = { ownerQa: deferred(), crossTeam: deferred(), ensure: deferred(), teamFind: deferred(), agents: deferred(), groupBy: deferred(), oauth: deferred() };
  const prisma = {
    team: { findFirst: (args) => { started.push("teamFind"); calls.teamFind = args; return d.teamFind.promise; } },
    agent: { findMany: (args) => { started.push("agents"); calls.agentFind = args; return d.agents.promise; } },
    comment: { groupBy: (args) => { started.push("groupBy"); calls.groupBy = args; return d.groupBy.promise; } },
    oAuthAuthorizationCode: { findMany: (args) => { started.push("oauth"); calls.oauth = args; return d.oauth.promise; } },
  };
  const route = loadModule("src/app/api/agents/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/prisma": { default: prisma }, "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/flags": { ...stubFlags({}), isOwnerOrQaUserId: () => { started.push("ownerQa"); return d.ownerQa.promise; } },
    "@/lib/agents/crossTeam": { crossTeamAgentsEnabled: () => { started.push("crossTeam"); return d.crossTeam.promise; }, ownerTeamWhere: (id) => ({ OR: [{ googleAccount: { userId: id } }] }) },
    "@/lib/agents/maskAgentProviderKey": { maskAgentProviderKey: () => null }, "@/lib/mcp/auth": {}, "@/utils/controllers/agents/boardMembers": {},
    "@/utils/controllers/agents/teamScope": { getAgentTeamId: () => "team" }, "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: async () => true },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "@/utils/controllers/agents/ensureDefaultTeamAgent": { ensureDefaultTeamAgent: () => { started.push("ensure"); return d.ensure.promise; } },
  });
  const pending = route.GET({ headers: {}, url: "https://example.test/api/agents?teamId=team" });
  await waitFor(() => started, 3);
  assert.deepEqual([...started].sort(), ["crossTeam", "ownerQa", "teamFind"]);
  assert.deepEqual(calls.teamFind.where, { id: "team", OR: [{ googleAccount: { userId: 6 } }] });
  d.ownerQa.resolve(true); d.crossTeam.resolve(true); d.teamFind.resolve({ id: "team" });
  await waitFor(() => started, 5);
  assert.deepEqual([...started].slice(3).sort(), ["agents", "ensure"]);
  assert.equal(calls.agentFind.relationLoadStrategy, undefined);
  d.ensure.resolve({ id: "agent-1", created: false });
  d.agents.resolve([{ id: "agent-1", userId: 9, displayName: "Helper", visibility: "TEAM", photoURL: null, createdAt: new Date("2026-01-01"), revokedAt: null, heartbeatAt: null, mcpTokenJti: null, mcpTokenExpiresAt: null, permissions: null, runtimeType: "EXTERNAL", prompt: null, byokApiKeys: [], members: [{ project: { id: 15, name: "Board", teamId: "team", title: null } }] }]);
  await waitFor(() => started, 7);
  assert.deepEqual([...started].slice(5).sort(), ["groupBy", "oauth"]); assert.deepEqual(calls.oauth.distinct, ["agent_id"]);
  assert.equal(calls.oauth.relationLoadStrategy, undefined);
  d.groupBy.resolve([]); d.oauth.resolve([{ agent_id: "agent-1", client: { client_id: "client-1", client_name: "Client" }, createdAt: new Date("2026-01-02") }]);
  const response = await pending;
  assert.equal(response.status, 200); assert.equal(response.body.success, true);
  assert.deepEqual(response.body.agents.map((agent) => ({ id: agent.id, role: agent.role, boards: agent.boards, client: agent.lastOAuthMcpClient })), [{ id: "agent-1", role: "write", boards: [{ id: 15, name: "Board" }], client: { clientId: "client-1", clientName: "Client", lastAuthorizedAt: "2026-01-02T00:00:00.000Z" } }]);
});

test("next task GET overlaps done title and parked section reads", async () => {
  const started = []; const d = { done: deferred(), sections: deferred() };
  const prisma = {
    project: { findFirst: async () => ({ id: 15 }) },
    section: { findMany: () => { started.push("sections"); return d.sections.promise; } },
    task: { findMany: async () => [] },
  };
  const { GET } = loadModule("src/lib/mcp/operations/tasks/next/operation.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }) },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } }, "@/lib/api/refusal": { refusalOf: () => null, refusalResponse: () => null },
    "@/lib/prisma": { default: prisma }, "@/lib/mcp/tasks/priorityScore": { priorityScore: () => 0 },
    "@/lib/mcp/tasks/otherAgentAssignee": { otherAgentAssigneeWhere: () => ({}) }, "@/lib/mcp/tasks/takenWork": { hasOpenRecordedBlocker: () => false, takenWorkWhere: () => ({}) },
    "@/lib/mcp/boards/columnRole": { columnRole: (title) => title.toLowerCase() === "done" ? "done" : "" }, "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/notifications/inboxZero": { loadDoneTitlesByProject: () => { started.push("done"); return d.done.promise; } },
    "@/lib/mcp/listParams": { findIdParamOutOfRange: () => null, idOutOfRangeMessage: () => "", parseSectionFilter: () => ({ section: null, sectionId: undefined }) },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, page) => page },
  });
  const pending = GET({ nextUrl: { searchParams: new URLSearchParams("project_id=15") } });
  await waitFor(() => started, 2); assert.deepEqual([...started].sort(), ["done", "sections"]);
  d.done.resolve(new Map([[15, new Set(["done"])]])); d.sections.resolve([{ section_title: "AI Review" }]);
  const response = await pending;
  assert.equal(response.status, 200); assert.equal(response.body.success, true); assert.deepEqual(response.body.tasks, []);
});
