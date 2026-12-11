const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { load } = require("./task-route-loader.cjs");

const OWNER = 6;
const OTHER_OWNER = 7;
const FLAG = "htpr-10265-agent-self-join";
const LEGACY_FLAG = "htpr-9625-agents-join-boards";

const FRESH = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TEAM_A_AGENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PINNED = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const FOREIGN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function matches(row, where) {
  if (!row || !where) return false;
  return Object.entries(where).every(([key, value]) => {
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

function invite(projectId, agentId) {
  return `Ask a member of board ${projectId} to run: hypertask project invite ${projectId} --user ${agentId}`;
}

function harness(options = {}) {
  const agent = (id, overrides = {}) => ({
    id,
    userId: OWNER,
    displayName: `agent ${id.slice(0, 4)}`,
    permissions: { role: "admin" },
    revokedAt: null,
    archivedAt: null,
    boardHomeTeamId: null,
    credentialTeamId: null,
    credentialTeamAccessBinding: null,
    crossTeamHomeTeamId: null,
    crossTeamAccessGranted: false,
    ...overrides,
  });
  const state = {
    expanded: options.expanded === true,
    legacy: options.legacy === true,
    actingAgentId: options.actingAgentId ?? null,
    teamScope: null,
    access: [],
    transactions: 0,
    teams: {
      "team-a": { id: "team-a", googleAccount: { userId: OWNER }, members: [] },
      "team-b": { id: "team-b", googleAccount: { userId: OWNER }, members: [] },
      "team-c": { id: "team-c", googleAccount: { userId: OTHER_OWNER }, members: [] },
    },
    projects: [
      { id: 1, teamId: "team-a", ownerId: OWNER, status: "Normal" },
      { id: 15, teamId: "team-a", ownerId: OWNER, status: "Normal" },
      { id: 20, teamId: "team-b", ownerId: OWNER, status: "Normal" },
      { id: 30, teamId: "team-c", ownerId: OTHER_OWNER, status: "Normal" },
      { id: 31, teamId: "team-a", ownerId: OTHER_OWNER, status: "Normal" },
      { id: 32, teamId: "team-a", ownerId: OTHER_OWNER, status: "Normal" },
      { id: 40, teamId: null, ownerId: OWNER, status: "Normal" },
      { id: 41, teamId: "team-a", ownerId: OWNER, status: "Archive" },
    ],
    agents: [
      agent(FRESH),
      agent(TEAM_A_AGENT, { boardHomeTeamId: "team-a" }),
      agent(PINNED, { boardHomeTeamId: "team-a", credentialTeamId: "team-a" }),
      agent(FOREIGN, { userId: OTHER_OWNER, boardHomeTeamId: "team-c" }),
    ],
    members: [
      { id: 100, projectId: 1, userId: OWNER, agentId: TEAM_A_AGENT, status: "Accepted" },
      { id: 101, projectId: 1, userId: OWNER, agentId: PINNED, status: "Accepted" },
      { id: 102, projectId: 31, userId: OWNER, agentId: null, status: "Accepted", role: "Admin" },
      { id: 103, projectId: 32, userId: OWNER, agentId: null, status: "Accepted", role: "Member" },
    ],
  };

  const agentRow = (row) => row && { ...row };
  const memberRow = (row) => ({
    ...row,
    agent: row.agentId ? agentRow(state.agents.find((item) => item.id === row.agentId)) : null,
  });
  const projectView = (row) => row && {
    ...row,
    team: state.teams[row.teamId] ?? null,
    members: state.members.filter((item) => item.projectId === row.id).map(memberRow),
  };
  const agentView = (row) => row && {
    ...row,
    members: state.members
      .filter((item) => item.agentId === row.id)
      .map((item) => ({
        projectId: item.projectId,
        project: { teamId: state.projects.find((project) => project.id === item.projectId)?.teamId ?? null },
      })),
  };

  const prisma = {
    project: {
      findFirst: async ({ where }) => state.projects.map(projectView).find((row) => matches(row, where)) ?? null,
    },
    agent: {
      findFirst: async ({ where }) => state.agents.map(agentView).find((row) => matches(row, where)) ?? null,
      findUnique: async ({ where }) => {
        const row = state.agents.find((item) => item.id === where.id);
        return row ? { permissions: row.permissions } : null;
      },
      update: async ({ where, data }) => {
        const row = state.agents.find((item) => item.id === where.id);
        Object.assign(row, data);
        return row;
      },
    },
    member: {
      findFirst: async ({ where }) => state.members.map(memberRow).find((row) => matches(row, where)) ?? null,
      findMany: async ({ where }) => state.members.map(memberRow).filter((row) => matches(row, where)),
      createMany: async ({ data }) => {
        for (const row of data) state.members.push({ id: 200 + state.members.length, ...row });
        return { count: data.length };
      },
      create: async ({ data }) => {
        const row = { id: 300 + state.members.length, status: "Accepted", ...data };
        state.members.push(row);
        const row_agent = state.agents.find((item) => item.id === row.agentId);
        return { ...row, agent: { id: row_agent.id, displayName: row_agent.displayName }, user: { id: row.userId } };
      },
      deleteMany: async ({ where }) => {
        state.members = state.members.filter((row) => !matches(row, where));
        return { count: 0 };
      },
    },
    $transaction: async (run, settings) => {
      assert.deepEqual(settings, { isolationLevel: "Serializable" });
      state.transactions += 1;
      return run(prisma);
    },
  };

  const flags = {
    isFeatureEnabled: async (key) => {
      if (key === FLAG) return state.expanded;
      assert.equal(key, LEGACY_FLAG);
      return state.legacy;
    },
  };

  const validateProjectAccess = async (projectId, userId, agentId, teamScope) => {
    state.access.push({ projectId, userId, agentId: agentId ?? null });
    const project = state.projects.map(projectView).find((row) => matches(row, {
      id: projectId,
      status: "Normal",
      teamId: { not: null },
      ...(agentId
        ? { members: { some: { agentId, status: "Accepted", agent: { userId, revokedAt: null } } } }
        : { OR: [{ ownerId: userId }, { members: { some: { userId, agentId: null } } }] }),
      ...(teamScope ? { teamId: teamScope.teamId } : {}),
    }));
    return project
      ? { project, error: null }
      : { project: null, error: { status: 403, message: "No access" } };
  };

  const isProjectAdmin = async (userId, projectId) =>
    state.projects.some((project) => project.id === projectId && (
      project.ownerId === userId ||
      state.members.some((row) =>
        row.projectId === projectId && row.agentId === null && row.userId === userId &&
        row.status === "Accepted" && row.role === "Admin")
    ));

  const routeMocks = {
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": flags,
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (run) => run,
      validateMcpRouteAuth: async () => ({
        user: { id: OWNER, email: "owner@example.test", displayName: "Owner" },
        agentId: state.actingAgentId,
        teamScope: state.teamScope,
      }),
      checkMcpRouteRateLimit: async () => null,
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }),
    },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/mcp/tasks/services": { validateProjectAccess },
    "@/utils/controllers/projects/isProjectAdmin": { default: isProjectAdmin },
    "@/utils/controllers/projects/getProjectMembers": {},
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => true, recordAgentBoardScopeMiss: () => {} },
    "@/lib/agents/publicAgent": { publicAgentSelect: { id: true, displayName: true } },
    "@/lib/agents/visibility": {},
    "@/lib/mcp/managementKeyTeamScope": { agentWithinTeamWhere: () => ({}) },
    "@/lib/telemetry/analyticsIntents": {
      processAnalyticsIntentSoon: () => {},
      enqueueOutsideSaveAndProcessSoon: async (enqueue) => enqueue(),
    },
    "@/lib/telemetry/inviteAnalytics": { enqueueInviteSent: async () => null, enqueueMemberJoined: async () => null },
    "@/utils/controllers/logs/createLog": { default: () => {} },
    "@/utils/controllers/projects/getAll": { getProjectViewInclude: () => ({}) },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getViewFromProject: () => undefined },
    "@/utils/controllers/notifications/sendNotification": { sendEmailNotification: async () => true },
    "@/lib/demo/guestGuard": {},
    "@/lib/auth/getSessionUser": {},
    "@/utils/controllers/getMemberAndOwnerForBoard": {},
    "@/utils/controllers/members/addExistingUserToProject": {
      addExistingUserToProject: async (projectId, userId) => ({
        ok: true,
        outcome: "added",
        member: { id: 900, userId, displayName: "Person", email: "person@example.test" },
      }),
    },
    "@/lib/seatBillingLock": { withTeamSeatBillingLock: async (_teamId, run) => run(() => {}) },
    "@/lib/syncSeatBilling": { mutateAndSyncSeatBilling: async (_teamId, run) => run(() => {}) },
    "@/lib/teamMembership": { ensureTeamMembership: async () => ({ member: null, created: false }) },
    "@/utils/controllers/members/updateTrial": { updateTrial: async () => {} },
    ai: { tool: (definition) => definition },
    "@/lib/ai/bulkConfirmation": {},
    "@/lib/ai/tools/execution": { withToolErrors: (run) => run },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value },
  };

  const patchMocks = {
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": flags,
    "@/lib/agents/publicAgent": { publicAgentSelect: { id: true, displayName: true } },
    "@/lib/agents/visibility": {},
    "@/lib/agents/runtimeState": {},
    "@/lib/mcp/agents/lifecycle": {},
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      validateMcpAuth: async () => ({
        user: { id: OWNER, email: "owner@example.test" },
        agentId: state.actingAgentId,
        teamScope: state.teamScope,
      }),
      createMcpToken: () => "test-token",
      managementAgentTokenScope: (management) => management,
      agentTokenCredentialFields: () => ({ mcpTokenHash: "test-hash" }),
    },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => true, recordAgentBoardScopeMiss: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/mcp/managementKeyTeamScope": { agentWithinTeamWhere: () => ({}) },
  };

  const updates = load("src/lib/mcp/agents/lifecycleRequests.ts", patchMocks);
  const members = load("src/lib/mcp/operations/projects/[projectId]/members/operation.ts", routeMocks);

  return {
    state,
    agent: (id) => state.agents.find((row) => row.id === id),
    boards: (id) => state.members.filter((row) => row.agentId === id).map((row) => row.projectId),
    patch: (body, agentId = FRESH) =>
      updates.handlePatchAgentRequest({ json: async () => body }, agentId),
    invite: async (userToAdd, projectId = 15) =>
      members.POST(
        new NextRequest(`https://app.hypertask.ai/api/mcp/projects/${projectId}/members`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ userToAdd }),
        }),
        { params: Promise.resolve({ projectId: String(projectId) }) },
      ),
  };
}

async function refused(response, message, projectId, agentId = FRESH) {
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.equal(body.success, false);
  assert.equal(body.error, message ?? invite(projectId, agentId));
  return body;
}

test("the flag is one access-risk Owner and QA feature definition", () => {
  const { default: flag, HTPR_10265_AGENT_SELF_JOIN_FLAG: key } =
    load("src/lib/flags/definitions/htpr-10265-agent-self-join.ts");
  assert.equal(key, FLAG);
  assert.equal(flag.key, FLAG);
  assert.equal(flag.kind, "feature");
  assert.equal(flag.defaultMode, "OWNER_AND_QA");
  assert.equal(flag.releaseRisk.risk, "small");
  assert.equal(flag.releaseRisk.highRisk, "access");
  assert.equal(flag.releaseRisk.harmEvidence.harm, "auth-bypass");
});

test("flag on: a brand-new agent on no board joins its human's board through agents update", async () => {
  const h = harness({ expanded: true, actingAgentId: FRESH });
  const response = await h.patch({ add_project_ids: [15] });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.agent, { id: FRESH, project_ids: [15] });
  assert.deepEqual(body.changes, { added_projects: 1, removed_projects: 0 });
  assert.deepEqual(h.boards(FRESH), [15]);
  assert.equal(h.agent(FRESH).boardHomeTeamId, "team-a");
});

test("flag on: a brand-new agent on no board joins its human's board through project invite", async () => {
  const h = harness({ expanded: true, actingAgentId: FRESH });
  const response = await h.invite(FRESH, 15);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    projectId: 15,
    status: "added",
    agent: { id: FRESH, displayName: h.agent(FRESH).displayName },
  });
  assert.deepEqual(h.state.access.map((row) => row.agentId), [null]);
  assert.deepEqual(h.boards(FRESH), [15]);
});

test("flag on: an agent on one team joins its human's board on another team", async () => {
  const h = harness({ expanded: true, actingAgentId: TEAM_A_AGENT });
  const response = await h.patch({ add_project_ids: [20] }, TEAM_A_AGENT);
  assert.equal(response.status, 200);
  assert.deepEqual(h.boards(TEAM_A_AGENT), [1, 20]);
  assert.equal(h.agent(TEAM_A_AGENT).crossTeamHomeTeamId, "team-a");
  assert.equal(h.agent(TEAM_A_AGENT).crossTeamAccessGranted, true);

  const invited = harness({ expanded: true, actingAgentId: TEAM_A_AGENT });
  assert.equal((await invited.invite(TEAM_A_AGENT, 20)).status, 200);
  assert.deepEqual(invited.boards(TEAM_A_AGENT), [1, 20]);
});

test("flag on: a board the human administers as an accepted admin is allowed", async () => {
  const h = harness({ expanded: true, actingAgentId: FRESH });
  assert.equal((await h.patch({ add_project_ids: [31] })).status, 200);
  assert.deepEqual(h.boards(FRESH), [31]);
});

test("flag on: a board the human neither owns nor administers stays refused on both routes", async () => {
  const h = harness({ expanded: true, actingAgentId: FRESH });
  await refused(await h.patch({ add_project_ids: [30] }), undefined, 30);
  await refused(await h.invite(FRESH, 30), undefined, 30);

  const member = harness({ expanded: true, actingAgentId: FRESH });
  await refused(await member.patch({ add_project_ids: [32] }), undefined, 32);
  assert.equal(member.state.members.filter((row) => row.agentId === FRESH).length, 0);

  const unknown = harness({ expanded: true, actingAgentId: FRESH });
  await refused(await unknown.invite(FRESH, 999), undefined, 999);
  await refused(await unknown.invite(FRESH, 40), undefined, 40);
  assert.deepEqual(unknown.boards(FRESH), []);
});

test("flag on: a team-pinned agent stays refused on a board in another team", async () => {
  const h = harness({ expanded: true, actingAgentId: PINNED });
  await refused(await h.patch({ add_project_ids: [20] }, PINNED), undefined, 20, PINNED);
  await refused(await h.invite(PINNED, 20), undefined, 20, PINNED);
  assert.deepEqual(h.boards(PINNED), [1]);

  const sameTeam = harness({ expanded: true, actingAgentId: PINNED });
  assert.equal((await sameTeam.patch({ add_project_ids: [15] }, PINNED)).status, 200);
  assert.deepEqual(sameTeam.boards(PINNED), [1, 15]);
});

test("flag on: a revoked, archived, foreign or teamless-board self-join stays refused", async () => {
  const revoked = harness({ expanded: true, actingAgentId: FRESH });
  revoked.agent(FRESH).revokedAt = new Date();
  await refused(await revoked.patch({ add_project_ids: [15] }), undefined, 15);
  await refused(await revoked.invite(FRESH, 15), undefined, 15);

  const archived = harness({ expanded: true, actingAgentId: FRESH });
  archived.agent(FRESH).archivedAt = new Date();
  await refused(await archived.patch({ add_project_ids: [15] }), undefined, 15);

  const foreign = harness({ expanded: true, actingAgentId: FOREIGN });
  await refused(await foreign.patch({ add_project_ids: [30] }, FOREIGN), undefined, 30, FOREIGN);

  const teamless = harness({ expanded: true, actingAgentId: FRESH });
  await refused(await teamless.patch({ add_project_ids: [40] }), undefined, 40);
});

test("flag on: adding another agent or person keeps every existing check", async () => {
  const h = harness({ expanded: true, actingAgentId: TEAM_A_AGENT });
  const other = await h.patch({ add_project_ids: [15] }, FRESH);
  assert.equal(other.status, 403);
  assert.match((await other.json()).error, /not a member of project 15/);
  assert.deepEqual(h.boards(FRESH), []);

  const outside = await h.patch({ add_project_ids: [32] }, TEAM_A_AGENT);
  assert.equal(outside.status, 403);
  assert.match((await outside.json()).error, /project invite/);

  const person = await h.invite(OTHER_OWNER, 15);
  assert.equal(person.status, 403);
  assert.match((await person.json()).error, /not have permission to add members/);

  const ownBoard = await h.invite(OTHER_OWNER, 1);
  assert.equal(h.boards(FRESH).length, 0);
  assert.notEqual(ownBoard.status, 403);
});

test("flag on: an agent with a read role cannot self-join a board it does not administer", async () => {
  const h = harness({ expanded: true, actingAgentId: FRESH });
  h.agent(FRESH).permissions = { role: "read" };
  h.state.actingAgentId = FRESH;
  const selfJoin = await h.patch({ add_project_ids: [15] });
  assert.equal(selfJoin.status, 200);
  const other = await h.patch({ add_project_ids: [20] }, TEAM_A_AGENT);
  assert.equal(other.status, 403);
  assert.equal((await other.json()).code, "insufficient_scope");
});

test("flag off keeps today's refusals on both routes", async () => {
  const h = harness({ expanded: false, actingAgentId: FRESH });
  await refused(await h.patch({ add_project_ids: [15] }), undefined, 15);
  assert.deepEqual(h.boards(FRESH), []);

  const crossTeam = harness({ expanded: false, actingAgentId: TEAM_A_AGENT });
  await refused(await crossTeam.patch({ add_project_ids: [20] }, TEAM_A_AGENT), undefined, 20, TEAM_A_AGENT);

  const teamless = harness({ expanded: false, actingAgentId: FRESH });
  await refused(
    await teamless.invite(FRESH, 15),
    "User does not have permission to add members to this project",
    15,
  );
  assert.deepEqual(teamless.state.access.map((row) => row.agentId), [FRESH]);
});

test("flag off keeps the legacy same-team self-join working", async () => {
  const h = harness({ expanded: false, legacy: true, actingAgentId: TEAM_A_AGENT });
  const response = await h.patch({ add_project_ids: [15] }, TEAM_A_AGENT);
  assert.equal(response.status, 200);
  assert.deepEqual(h.boards(TEAM_A_AGENT), [1, 15]);
});
