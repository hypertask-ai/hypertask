const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { teamFixture } = require("./helpers/htpr-7179-team.cjs");

const TEAM_IDS = Array.from({ length: 41 }, (_, index) => (index < 2 ? ["team-a", "team-b"][index] : `team-${index + 1}`));

async function readContext(actor, prepare = () => {}) {
  const f = teamFixture("ENFORCE", actor);
  f.user.accountId = "account";
  f.agent.displayName = "Self";
  for (const project of f.projects) {
    if (project.id !== 15) project.members = project.members.filter((member) => member.agentId === null);
  }
  const siblings = [f.projects[0], f.projects[3]].map((project, index) => ({
    ...f.agent, id: `sibling-${index}`, displayName: `Sibling ${index}`, members: [{ project }],
  }));
  f.prisma.agent = f.model([f.agent, ...siblings], "agent");
  const teams = TEAM_IDS.map((id) => ({ id, title: id, googleAccountId: "account" }));
  f.prisma.team = f.model(teams, "team");
  f.prisma.member_Team = f.model(teams.map((team, id) => ({ id, userId: f.user.id, teamId: team.id, team, status: "Accepted" })), "team-member");
  prepare(f);
  const { GET } = f.load("src/lib/mcp/operations/user/context/operation.ts");
  const response = await GET(new NextRequest("http://localhost/api/mcp/user/context"));
  assert.equal(response.status, 200);
  return response.json();
}

const ids = (rows) => rows.map((row) => row.id).sort();

test("a single-board agent sees only its board's team and itself", async () => {
  const body = await readContext("unbound");
  assert.deepEqual(ids(body.projects), [15]);
  assert.deepEqual(ids(body.teams), ["team-a"]);
  assert.deepEqual(body.all_agents, [{ id: "scope-agent", displayName: "Self" }]);
  assert.deepEqual(body.connected_agent, body.all_agents[0]);
});

test("an agent with no boards sees no teams and only itself", async () => {
  const body = await readContext("unbound", (f) => { f.projects[0].members = []; });
  assert.deepEqual([body.projects, body.teams, ids(body.all_agents)], [[], [], ["scope-agent"]]);
});

test("a person still sees every team and every agent they own", async () => {
  const body = await readContext("human");
  assert.deepEqual(ids(body.teams), [...TEAM_IDS].sort());
  assert.deepEqual(ids(body.all_agents), ["scope-agent", "sibling-0", "sibling-1"]);
  assert.equal(body.connected_agent, null);
});
