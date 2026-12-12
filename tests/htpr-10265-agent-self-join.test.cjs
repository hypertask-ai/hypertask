const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { load } = require("./task-route-loader.cjs");

const OWNER = 6, OTHER_OWNER = 7;
const FLAG = "htpr-10265-agent-self-join", LEGACY_FLAG = "htpr-9625-agents-join-boards", DEVICE_UNPIN_FLAG = "htpr-10287-device-login-unpin";
const FRESH = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", TEAM_A_AGENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PINNED = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", FOREIGN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function matches(row, where) {
  return Boolean(row && where) && Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some((part) => matches(row, part));
    if (key === "AND") return value.every((part) => matches(row, part));
    const actual = row[key];
    if (value === null) return actual == null;
    if (typeof value !== "object") return actual === value;
    if ("in" in value) return value.in.includes(actual);
    if ("not" in value) return value.not === null ? actual != null : actual !== value.not;
    if ("some" in value) return Array.isArray(actual) && actual.some((item) => matches(item, value.some));
    if ("none" in value) return Array.isArray(actual) && !actual.some((item) => matches(item, value.none));
    if ("is" in value) return matches(actual, value.is);
    return matches(actual, value);
  });
}

const invite = (projectId, agentId) => `Ask a member of board ${projectId} to run: hypertask project invite ${projectId} --user ${agentId}`;
const project = (id, teamId, ownerId = OWNER, status = "Normal") => ({ id, teamId, ownerId, status });
const joined = (id, projectId, extra = {}) => ({ id, projectId, userId: OWNER, agentId: null, status: "Accepted", ...extra });

function harness({ expanded = false, legacy = false, actingAgentId = null } = {}) {
  const agent = (id, overrides = {}) => ({
    id, userId: OWNER, displayName: `agent ${id.slice(0, 4)}`, permissions: { role: "admin" }, revokedAt: null, archivedAt: null, boardHomeTeamId: null,
    credentialTeamId: null, credentialTeamAccessBinding: null, crossTeamHomeTeamId: null, crossTeamAccessGranted: false, ...overrides,
  });
  const state = { expanded, legacy, deviceUnpin: false, actingAgentId, teamScope: null, access: [],
    teams: { "team-a": { id: "team-a", googleAccount: { userId: OWNER }, members: [] }, "team-b": { id: "team-b", googleAccount: { userId: OWNER }, members: [] }, "team-c": { id: "team-c", googleAccount: { userId: OTHER_OWNER }, members: [] } },
    projects: [project(1, "team-a"), project(15, "team-a"), project(20, "team-b"), project(30, "team-c", OTHER_OWNER), project(31, "team-a", OTHER_OWNER), project(32, "team-a", OTHER_OWNER), project(40, null), project(41, "team-a", OWNER, "Archive")],
    agents: [agent(FRESH), agent(TEAM_A_AGENT, { boardHomeTeamId: "team-a" }), agent(PINNED, { boardHomeTeamId: "team-a", credentialTeamId: "team-a" }), agent(FOREIGN, { userId: OTHER_OWNER, boardHomeTeamId: "team-c" })],
    members: [joined(100, 1, { agentId: TEAM_A_AGENT }), joined(101, 1, { agentId: PINNED }), joined(102, 31, { role: "Admin" }), joined(103, 32, { role: "Member" })],
  };
  const memberRow = (row) => ({ ...row, agent: row.agentId ? { ...state.agents.find((item) => item.id === row.agentId) } : null }), projectView = (row) => row && { ...row, team: state.teams[row.teamId] ?? null, members: state.members.filter((item) => item.projectId === row.id).map(memberRow) };
  const agentView = (row) => row && { ...row, members: state.members.filter((item) => item.agentId === row.id).map((item) => ({ projectId: item.projectId, project: { teamId: state.projects.find((p) => p.id === item.projectId)?.teamId ?? null } })) };
  const prisma = {
    project: { findFirst: async ({ where }) => state.projects.map(projectView).find((row) => matches(row, where)) ?? null },
    agent: { findFirst: async ({ where }) => state.agents.map(agentView).find((row) => matches(row, where)) ?? null, findUnique: async ({ where }) => { const row = state.agents.find((item) => item.id === where.id); return row ? { permissions: row.permissions } : null; }, update: async ({ where, data }) => Object.assign(state.agents.find((item) => item.id === where.id), data) },
    member: { findFirst: async ({ where }) => state.members.map(memberRow).find((row) => matches(row, where)) ?? null, findMany: async ({ where }) => state.members.map(memberRow).filter((row) => matches(row, where)),
      createMany: async ({ data }) => { for (const row of data) state.members.push({ id: 200 + state.members.length, ...row }); return { count: data.length }; },
      create: async ({ data }) => {
        const owner = state.agents.find((item) => item.id === data.agentId), row = { id: 300 + state.members.length, status: "Accepted", ...data };
        state.members.push(row);
        return { ...row, agent: { id: owner.id, displayName: owner.displayName }, user: { id: row.userId } };
      },
    },
    $transaction: async (run, settings) => { assert.deepEqual(settings, { isolationLevel: "Serializable" }); return run(prisma); },
  };
  const flags = { isFeatureEnabled: async (key) => { if (key === FLAG) return state.expanded; if (key === DEVICE_UNPIN_FLAG) return state.deviceUnpin; assert.equal(key, LEGACY_FLAG); return state.legacy; } };
  const validateProjectAccess = async (projectId, userId, agentId, teamScope) => {
    state.access.push({ projectId, userId, agentId: agentId ?? null });
    const self = agentId ? { members: { some: { agentId, status: "Accepted", agent: { userId, revokedAt: null } } } } : { OR: [{ ownerId: userId }, { members: { some: { userId, agentId: null } } }] };
    const where = { id: projectId, status: "Normal", teamId: { not: null }, ...self, ...(teamScope ? { teamId: teamScope.teamId } : {}) };
    const found = state.projects.map(projectView).find((row) => matches(row, where));
    return found ? { project: found, error: null } : { project: null, error: { status: 403, message: "No access" } };
  };
  const isProjectAdmin = async (userId, projectId) => state.projects.some((row) => row.id === projectId && (row.ownerId === userId || state.members.some((item) => item.projectId === projectId && item.agentId === null && item.userId === userId && item.status === "Accepted" && item.role === "Admin")));
  const shared = {
    "@/lib/prisma": { default: prisma }, "@/lib/flags": flags, "@/lib/agents/publicAgent": { publicAgentSelect: { id: true, displayName: true } }, "@/lib/agents/visibility": {}, "@/lib/auth/agentScope": { agentScopeEnforced: () => true, recordAgentBoardScopeMiss: () => {} },
    "@/lib/mcp/managementKeyTeamScope": { agentWithinTeamWhere: () => ({}) }, "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  };
  const routeMocks = { ...shared,
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (run) => run, checkMcpRouteRateLimit: async () => null, readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }), validateMcpRouteAuth: async () => ({ user: { id: OWNER, email: "owner@example.test", displayName: "Owner" }, agentId: state.actingAgentId, teamScope: state.teamScope }) },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } }, "@/lib/mcp/tasks/services": { validateProjectAccess }, "@/utils/controllers/projects/isProjectAdmin": { default: isProjectAdmin }, "@/utils/controllers/projects/getProjectMembers": {},
    "@/lib/telemetry/analyticsIntents": { processAnalyticsIntentSoon: () => {}, enqueueOutsideSaveAndProcessSoon: async (enqueue) => enqueue() }, "@/lib/telemetry/inviteAnalytics": { enqueueInviteSent: async () => null, enqueueMemberJoined: async () => null },
    "@/utils/controllers/logs/createLog": { default: () => {} }, "@/utils/controllers/projects/getAll": { getProjectViewInclude: () => ({}) }, "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getViewFromProject: () => undefined }, "@/utils/controllers/notifications/sendNotification": { sendEmailNotification: async () => true },
    "@/lib/demo/guestGuard": {}, "@/lib/auth/getSessionUser": {}, "@/utils/controllers/getMemberAndOwnerForBoard": {}, "@/lib/teamMembership": { ensureTeamMembership: async () => ({ member: null, created: false }) }, "@/utils/controllers/members/updateTrial": { updateTrial: async () => {} },
    "@/utils/controllers/members/addExistingUserToProject": { addExistingUserToProject: async (projectId, userId) => ({ ok: true, outcome: "added", member: { id: 900, userId, displayName: "Person", email: "person@example.test" } }) },
    "@/lib/seatBillingLock": { withTeamSeatBillingLock: async (_teamId, run) => run(() => {}) }, "@/lib/syncSeatBilling": { mutateAndSyncSeatBilling: async (_teamId, run) => run(() => {}) },
    ai: { tool: (definition) => definition }, "@/lib/ai/bulkConfirmation": {}, "@/lib/ai/tools/execution": { withToolErrors: (run) => run }, "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value },
  };
  const patchMocks = { ...shared, "@/lib/mcp/auth": { checkMcpRateLimit: async () => null, createMcpToken: () => "test-token", managementAgentTokenScope: (management) => management, agentTokenCredentialFields: () => ({ mcpTokenHash: "test-hash" }), validateMcpAuth: async () => ({ user: { id: OWNER, email: "owner@example.test" }, agentId: state.actingAgentId, teamScope: state.teamScope }) },
    "@/lib/agents/runtimeState": {}, "@/lib/mcp/agents/lifecycle": {},
  };
  const updates = load("src/lib/mcp/agents/lifecycleRequests.ts", patchMocks), members = load("src/lib/mcp/operations/projects/[projectId]/members/operation.ts", routeMocks);
  return {
    state, agent: (id) => state.agents.find((row) => row.id === id), boards: (id) => state.members.filter((row) => row.agentId === id).map((row) => row.projectId),
    patch: (body, agentId = FRESH) => updates.handlePatchAgentRequest({ json: async () => body }, agentId),
    invite: async (userToAdd, projectId = 15) => members.POST(new NextRequest(`https://app.hypertask.ai/api/mcp/projects/${projectId}/members`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userToAdd }) }), { params: Promise.resolve({ projectId: String(projectId) }) }),
  };
}

async function refused(response, message, projectId, agentId = FRESH) {
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.deepEqual([body.success, body.error], [false, message ?? invite(projectId, agentId)]);
  return body;
}

async function refusedOnBothRoutes(h, projectId, agentId = FRESH) {
  await refused(await h.patch({ add_project_ids: [projectId] }, agentId), undefined, projectId, agentId);
  await refused(await h.invite(agentId, projectId), undefined, projectId, agentId);
}

test("the flag is one access-risk Owner and QA feature definition", () => {
  const { default: flag, HTPR_10265_AGENT_SELF_JOIN_FLAG: key } = load("src/lib/flags/definitions/htpr-10265-agent-self-join.ts");
  assert.deepEqual([key, flag.key, flag.kind, flag.defaultMode], [FLAG, FLAG, "feature", "OWNER_AND_QA"]);
  assert.deepEqual([flag.releaseRisk.risk, flag.releaseRisk.highRisk, flag.releaseRisk.harmEvidence.harm], ["small", "access", "auth-bypass"]);
});

test("flag on: a brand-new agent on no board joins its human's board through agents update", async () => {
  const h = harness({ expanded: true, actingAgentId: FRESH });
  const response = await h.patch({ add_project_ids: [15] }), body = await response.json();
  assert.deepEqual([response.status, body.agent, body.changes], [200, { id: FRESH, project_ids: [15] }, { added_projects: 1, removed_projects: 0 }]);
  assert.deepEqual([h.boards(FRESH), h.agent(FRESH).boardHomeTeamId], [[15], "team-a"]);
});

test("flag on: a brand-new agent on no board joins its human's board through project invite", async () => {
  const h = harness({ expanded: true, actingAgentId: FRESH });
  const response = await h.invite(FRESH, 15);
  assert.deepEqual([response.status, await response.json()], [200, { success: true, projectId: 15, status: "added", agent: { id: FRESH, displayName: h.agent(FRESH).displayName } }]);
  assert.deepEqual([h.state.access.map((row) => row.agentId), h.boards(FRESH)], [[null], [15]]);
});

test("flag on: an agent on one team joins its human's board on another team", async () => {
  const h = harness({ expanded: true, actingAgentId: TEAM_A_AGENT });
  assert.deepEqual([(await h.patch({ add_project_ids: [20] }, TEAM_A_AGENT)).status, h.boards(TEAM_A_AGENT)], [200, [1, 20]]);
  assert.deepEqual([h.agent(TEAM_A_AGENT).crossTeamHomeTeamId, h.agent(TEAM_A_AGENT).crossTeamAccessGranted], ["team-a", true]);
  const invited = harness({ expanded: true, actingAgentId: TEAM_A_AGENT });
  assert.equal((await invited.invite(TEAM_A_AGENT, 20)).status, 200);
  assert.deepEqual(invited.boards(TEAM_A_AGENT), [1, 20]);
});

test("flag on: a board the human administers as an accepted admin is allowed", async () => {
  const h = harness({ expanded: true, actingAgentId: FRESH });
  assert.deepEqual([(await h.patch({ add_project_ids: [31] })).status, h.boards(FRESH)], [200, [31]]);
});

test("flag on: a board the human neither owns nor administers stays refused on both routes", async () => {
  await refusedOnBothRoutes(harness({ expanded: true, actingAgentId: FRESH }), 30);
  const member = harness({ expanded: true, actingAgentId: FRESH });
  await refused(await member.patch({ add_project_ids: [32] }), undefined, 32);
  const unknown = harness({ expanded: true, actingAgentId: FRESH });
  await refused(await unknown.invite(FRESH, 999), undefined, 999);
  await refused(await unknown.invite(FRESH, 40), undefined, 40);
  assert.deepEqual([member.boards(FRESH), unknown.boards(FRESH)], [[], []]);
});

test("flag on: a team-pinned agent stays refused on a board in another team", async () => {
  const h = harness({ expanded: true, actingAgentId: PINNED });
  await refusedOnBothRoutes(h, 20, PINNED);
  assert.deepEqual(h.boards(PINNED), [1]);
  const sameTeam = harness({ expanded: true, actingAgentId: PINNED });
  assert.deepEqual([(await sameTeam.patch({ add_project_ids: [15] }, PINNED)).status, sameTeam.boards(PINNED)], [200, [1, 15]]);
});

test("flag on: a revoked, archived, foreign or teamless-board self-join stays refused", async () => {
  const revoked = harness({ expanded: true, actingAgentId: FRESH });
  revoked.agent(FRESH).revokedAt = new Date(); await refusedOnBothRoutes(revoked, 15);
  const archived = harness({ expanded: true, actingAgentId: FRESH });
  archived.agent(FRESH).archivedAt = new Date(); await refused(await archived.patch({ add_project_ids: [15] }), undefined, 15);
  await refused(await harness({ expanded: true, actingAgentId: FOREIGN }).patch({ add_project_ids: [30] }, FOREIGN), undefined, 30, FOREIGN);
  await refused(await harness({ expanded: true, actingAgentId: FRESH }).patch({ add_project_ids: [40] }), undefined, 40);
});

test("flag on: adding another agent or person keeps every existing check", async () => {
  const h = harness({ expanded: true, actingAgentId: TEAM_A_AGENT });
  const other = await h.patch({ add_project_ids: [15] }, FRESH);
  assert.equal(other.status, 403); assert.match((await other.json()).error, /not a member of project 15/);
  assert.match((await (await h.patch({ add_project_ids: [32] }, TEAM_A_AGENT)).json()).error, /project invite/);
  assert.match((await (await h.invite(OTHER_OWNER, 15)).json()).error, /not have permission to add members/);
  assert.deepEqual([(await h.invite(OTHER_OWNER, 1)).status === 403, h.boards(FRESH)], [false, []]);
});

test("flag on: an agent with a read role cannot self-join a board it does not administer", async () => {
  const h = harness({ expanded: true, actingAgentId: FRESH });
  h.agent(FRESH).permissions = { role: "read" }; assert.equal((await h.patch({ add_project_ids: [15] })).status, 200);
  const other = await h.patch({ add_project_ids: [20] }, TEAM_A_AGENT);
  assert.deepEqual([other.status, (await other.json()).code], [403, "insufficient_scope"]);
});

test("flag on: an agent already on the board gets an idempotent 200 from project invite", async () => {
  const h = harness({ expanded: true, actingAgentId: TEAM_A_AGENT });
  const response = await h.invite(TEAM_A_AGENT, 1), body = await response.json();
  assert.deepEqual([response.status, body.success, body.status], [200, true, "added"]);
  assert.deepEqual(h.boards(TEAM_A_AGENT), [1]);
});

test("flag off keeps today's refusals on both routes", async () => {
  const h = harness({ actingAgentId: FRESH });
  await refused(await h.patch({ add_project_ids: [15] }), undefined, 15);
  assert.deepEqual(h.boards(FRESH), []);
  const crossTeam = harness({ actingAgentId: TEAM_A_AGENT });
  await refused(await crossTeam.patch({ add_project_ids: [20] }, TEAM_A_AGENT), undefined, 20, TEAM_A_AGENT);
  const teamless = harness({ actingAgentId: FRESH });
  await refused(await teamless.invite(FRESH, 15), "User does not have permission to add members to this project", 15);
  assert.deepEqual(teamless.state.access.map((row) => row.agentId), [FRESH]);
});

test("flag off keeps the legacy same-team self-join working", async () => {
  const h = harness({ legacy: true, actingAgentId: TEAM_A_AGENT });
  assert.equal((await h.patch({ add_project_ids: [15] }, TEAM_A_AGENT)).status, 200);
  assert.deepEqual(h.boards(TEAM_A_AGENT), [1, 15]);
});
