const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 7;
const TEAM_ID = "team-uncovered";

function setup({ acceptedBoard = null, accessBoard = null, boardTeams = [], coveredAgents = [] } = {}) {
  const calls = { memberCreate: [], agentFindMany: [], seededTeams: [] };
  const tx = {
    $queryRaw: async () => [{ lock_result: "" }],
    agent: {
      findFirst: async () => null,
      create: async () => ({ id: "agent-new" }),
    },
    member: {
      create: async (args) => {
        calls.memberCreate.push(args);
        return { id: 1 };
      },
    },
  };
  const db = {
    agent: {
      findFirst: async ({ where }) => {
        calls.seededTeams.push(where.members.some.project.teamId);
        return null;
      },
      findMany: async (args) => {
        calls.agentFindMany.push(args);
        return coveredAgents;
      },
    },
    project: {
      findFirst: async ({ where }) => (where.AND ? acceptedBoard : accessBoard),
      findMany: async () => boardTeams,
    },
    team: { findFirst: async () => ({ id: TEAM_ID }) },
    $transaction: async (run) => run(tx),
  };
  const controller = loadModule("src/utils/controllers/agents/ensureDefaultTeamAgent.ts", {
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });
  return { calls, controller, db };
}

test("seeding on an accepted board returns only the member id", async () => {
  const { calls, controller, db } = setup({ acceptedBoard: { id: 15 } });
  assert.deepEqual(await controller.ensureDefaultTeamAgent(USER_ID, TEAM_ID, db), {
    id: "agent-new",
    created: true,
  });
  assert.deepEqual(calls.memberCreate, [{
    data: { projectId: 15, userId: USER_ID, agentId: "agent-new" },
    select: { id: true },
  }]);
});

test("seeding on a team access board returns only the member id", async () => {
  const { calls, controller, db } = setup({ accessBoard: { id: 22 } });
  assert.deepEqual(await controller.ensureDefaultTeamAgent(USER_ID, TEAM_ID, db), {
    id: "agent-new",
    created: true,
  });
  assert.deepEqual(calls.memberCreate, [{
    data: { projectId: 22, userId: USER_ID, agentId: "agent-new" },
    select: { id: true },
  }]);
});
