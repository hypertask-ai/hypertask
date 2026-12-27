const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { loadRouteWrapper } = require("./helpers/mcp-route-wrapper.cjs");
const { access, enforcedScope, matches } = require("./helpers/agent-board-scope.cjs");

const CALLER = 6;
const OWN_TEAM_BOARD = 15;
const ADMIN_MEMBER_BOARD = 16;
const OTHER_TEAM_BOARD = 20;
const teamScope = { teamId: "team-10", accessBinding: "binding-10" };
const boards = [
  { id: OWN_TEAM_BOARD, ownerId: CALLER, teamId: "team-10", status: "Normal", members: [] },
  {
    id: ADMIN_MEMBER_BOARD, ownerId: 7, teamId: "team-10", status: "Normal",
    members: [{ userId: CALLER, agentId: null, status: "Accepted", role: "Admin" }],
  },
  { id: OTHER_TEAM_BOARD, ownerId: CALLER, teamId: "team-20", status: "Normal", members: [] },
];

async function deleteBoard(projectId, scope) {
  const deleted = [];
  const stubs = {
    "@/lib/auth/agentScope": enforcedScope,
    "@/lib/aiFeedback/automatic": { queueRestFailure: () => {} },
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      validateMcpAuth: async () => ({ user: { id: CALLER }, agentId: null, teamScope: scope }),
    },
    "@/lib/mcp/tasks/agentMutationLeaseAdoption": {},
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/prisma": {
      __esModule: true,
      default: { project: { findFirst: async ({ where }) => boards.find((board) => matches(board, where)) ?? null } },
    },
    "@/utils/controllers/projects/boardQuota": { isDeletedBoardError: () => false },
    "@/utils/controllers/projects/getAllIncludes": access,
    "@/utils/controllers/projects/delete": {
      __esModule: true,
      default: async (id, userId) => {
        deleted.push({ id, userId });
        return { status: 200, json: { message: "Success" } };
      },
    },
  };
  const { POST } = loadModule("src/lib/mcp/operations/projects/archive/operation.ts", {
    ...stubs,
    "@/lib/mcp/routeWrapper": loadRouteWrapper(stubs),
  });
  const response = await POST(new NextRequest("https://app.hypertask.ai/api/mcp/projects/archive", {
    method: "POST",
    body: JSON.stringify({ project_id: projectId, status: "Deleted" }),
  }));
  return { status: response.status, deleted };
}

test("a team key cannot delete a board its user owns in another team", async () => {
  assert.deepEqual(await deleteBoard(OTHER_TEAM_BOARD, teamScope), { status: 404, deleted: [] });
});

for (const [role, board] of [["owner", OWN_TEAM_BOARD], ["admin member", ADMIN_MEMBER_BOARD]]) {
  test(`a team key still deletes a board in its own team for the board ${role}`, async () => {
    assert.deepEqual(await deleteBoard(board, teamScope), {
      status: 200,
      deleted: [{ id: board, userId: CALLER }],
    });
  });
}

test("an account-wide key still deletes boards in any team", async () => {
  assert.deepEqual(await deleteBoard(OTHER_TEAM_BOARD, null), {
    status: 200,
    deleted: [{ id: OTHER_TEAM_BOARD, userId: CALLER }],
  });
});
