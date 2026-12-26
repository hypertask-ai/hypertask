const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function setup(accountId) {
  const started = new Map();
  const teamCalls = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const gated = (name, value) => async (args) => {
    started.set(name, args);
    await gate;
    return value;
  };
  const prisma = {
    user: { findUnique: gated("user", { accountId }) },
    member_Team: {
      findMany: gated("memberTeams", [
        { team: { id: "team-b", title: "Beta" } },
        { team: null },
      ]),
    },
    project: {
      findMany: gated("projects", [{
        id: 15,
        title: "Board",
        description: null,
        name: "board",
        ownerId: 6,
        owner: { id: 6, email: "owner@example.com", displayName: "Owner" },
        status: "Normal",
        sections: ["Todo"],
        section: [{ id: 1, section_title: "Todo" }],
        labels: [{ id: 2, value: "Bug" }],
        createdAt: new Date("2026-01-01T00:00:00Z"),
        _count: { members: 3, tasks: 7 },
      }]),
    },
    agent: { findMany: gated("agents", [{ id: "agent-1", displayName: "Helper" }]) },
    team: {
      findMany: async (args) => {
        teamCalls.push(args);
        return [{ id: "team-a", title: "Alpha" }];
      },
    },
  };
  const { createGetUserContextTool } = loadModule("src/lib/ai/tools/getUserContext.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value },
  });
  const { execute } = createGetUserContextTool({
    sendStatus: () => {},
    user: { id: 6, email: "user@example.com", displayName: "User" },
  }).hypertask_get_user_context;
  return { execute, release, started, teamCalls };
}

for (const { accountId, teams, teamQueries } of [
  {
    accountId: "account-6",
    teams: [{ id: "team-a", title: "Alpha" }, { id: "team-b", title: "Beta" }],
    teamQueries: [{ where: { googleAccountId: "account-6" }, select: { id: true, title: true } }],
  },
  { accountId: null, teams: [{ id: "team-b", title: "Beta" }], teamQueries: [] },
]) {
  test(`user context overlaps its four lookups with accountId ${accountId}`, async () => {
    const { execute, release, started, teamCalls } = setup(accountId);
    const pending = execute({});
    await nextTurn();
    const startedBeforeRelease = [...started.keys()].sort();
    release();
    const result = await pending;

    assert.deepEqual(startedBeforeRelease, ["agents", "memberTeams", "projects", "user"]);
    assert.equal(started.get("memberTeams").relationLoadStrategy, "join");
    assert.equal(started.get("projects").relationLoadStrategy, "join");
    assert.deepEqual(teamCalls, teamQueries);
    assert.deepEqual(result.teams, teams);
    assert.equal(result.projects.length, 1);
    assert.equal(result.projects[0].memberCount, 3);
    assert.equal(result.projects[0].taskCount, 7);
    assert.deepEqual(result.all_agents, [{ id: "agent-1", displayName: "Helper" }]);
  });
}
