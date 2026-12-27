const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

function recorder(calls, name, result) {
  return async (args) => {
    calls[name] = args;
    return result;
  };
}

function unexpectedWrite() {
  throw new Error("unexpected write");
}

function memberStubs(prisma) {
  return {
    "@/lib/prisma": { default: { ...prisma, $transaction: unexpectedWrite } },
    "@/lib/flags": {
      HTPR_10125_ATOMIC_BOARD_JOIN_FLAG: "htpr-10125-atomic-board-join",
      ...stubFlags({ "htpr-10125-atomic-board-join": false }),
    },
    "@/lib/mcp/agents/delegatedAccess": {
      AgentBoardInviteScopeError: class extends Error {},
      assertAgentBoardInviteScope: unexpectedWrite,
    },
    "@/lib/telemetry/analyticsIntents": { processAnalyticsIntentSoon: unexpectedWrite },
    "@/lib/telemetry/inviteAnalytics": { enqueueMemberJoined: unexpectedWrite },
    "@/lib/seatBillingLock": { withTeamSeatBillingLock: unexpectedWrite },
    "@/lib/syncSeatBilling": { mutateAndSyncSeatBilling: unexpectedWrite },
    "@/lib/teamMembership": { ensureTeamMembership: unexpectedWrite },
    "@/utils/controllers/logs/createLog": { default: unexpectedWrite },
    "../logs/createLog": { default: unexpectedWrite },
    "@/utils/controllers/members/updateTrial": { updateTrial: unexpectedWrite },
    "./updateTrial": { updateTrial: unexpectedWrite },
  };
}

test("GET /api/tasks/cycle joins the task read and returns the cycle payload", async () => {
  const calls = {};
  const cycle = { id: 11, number: 1, projectId: 15 };
  const { GET } = loadModule("src/app/api/tasks/cycle/route.ts", {
    "@/lib/prisma": { default: {
      task: {
        findFirst: recorder(calls, "task", {
          id: 50,
          cycleId: 11,
          projectId: 15,
          project: { cyclesEnabled: true },
          cycle,
        }),
      },
      cycle: { findMany: async () => [cycle] },
    } },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 6 }) },
    "@/lib/cycleService": { getProjectCycleOverview: async () => ({ current: cycle, next: null }) },
    "@/lib/realtime/server": { broadcastBoardChange: unexpectedWrite, broadcastTaskChange: unexpectedWrite },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/tasks/assertTaskAccess": { taskAccessWhere: (_userId, id) => ({ id }) },
    "@/utils/controllers/tasks/single": { updateTaskSingle: unexpectedWrite },
  });

  const response = await GET(new NextRequest("https://app.hypertask.ai/api/tasks/cycle?taskId=50"));

  assert.equal(response.status, 200);
  assert.equal(calls.task.relationLoadStrategy, "join");
  assert.equal(calls.task.where.id, 50);
  assert.deepEqual(await response.json(), {
    enabled: true,
    assignedCycle: cycle,
    cycles: [{ ...cycle, assignable: true }],
    nextCursor: null,
  });
});

test("getInvite joins the invite read and returns the invited project", async () => {
  const calls = {};
  const invite = { id: "invite-1", projectId: 15, project: { id: 15, title: "Board" } };
  const getInvite = loadModule("src/utils/controllers/invite/getInvite.ts", {
    "@/lib/prisma": { default: { invite: { findFirst: recorder(calls, "invite", invite) } } },
  }).default;

  assert.deepEqual(await getInvite("invite-1"), { status: 200, json: invite });
  assert.equal(calls.invite.relationLoadStrategy, "join");
  assert.deepEqual(calls.invite.where, { id: "invite-1" });
});

test("addExistingUserToProject joins the board read and reports its owner as already a member", async () => {
  const calls = {};
  const { addExistingUserToProject } = loadModule(
    "src/utils/controllers/members/addExistingUserToProject.ts",
    memberStubs({
      user: { findUnique: async () => ({ id: 6, displayName: "Owner", email: "owner@example.test" }) },
      project: { findFirst: recorder(calls, "project", { id: 15, ownerId: 6 }) },
    }),
  );

  assert.deepEqual(await addExistingUserToProject(15, 6), {
    ok: true,
    outcome: "already_member",
    member: { id: null, userId: 6, displayName: "Owner", email: "owner@example.test" },
  });
  assert.equal(calls.project.relationLoadStrategy, "join");
});

test("membersInvite joins its board, member, invite and team reads", async () => {
  const calls = {};
  const membersInvite = loadModule(
    "src/utils/controllers/members/invite.ts",
    memberStubs({
      user: { findUnique: async () => ({ id: 6 }) },
      project: { findFirst: recorder(calls, "project", { id: 15, ownerId: 7, teamId: null, team: null }) },
      member: { findFirst: recorder(calls, "member", null) },
      invite: { findFirst: recorder(calls, "invite", { id: "invite-1", projectId: 15, expired: false }) },
      member_Team: { findFirst: async () => null },
      team: { findUnique: recorder(calls, "team", null) },
    }),
  ).default;

  assert.deepEqual(await membersInvite(6, 15, "invite-1"), {
    status: 200,
    json: { member: null, trialStatus: false },
  });
  for (const name of ["project", "member", "invite", "team"]) {
    assert.equal(calls[name].relationLoadStrategy, "join", name);
  }
});
