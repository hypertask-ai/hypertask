const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const FLAG = "htpr-11184-task-delete-team-scope";
const OTHER_TEAM_TASK = 150;
const OWN_TEAM_TASK = 40600;
const ownTeam = { teamId: "team", accessBinding: "owner:account:0" };

async function trash(taskId, { teamScope = ownTeam, flag = true } = {}) {
  const f = fixture();
  const otherTeamBoard = f.projects.find((board) => board.id === 15);
  otherTeamBoard.teamId = "other-team";
  const trashed = [];
  const scheduled = [];
  f.prisma.$transaction = async () => {
    trashed.push(taskId);
    return { id: taskId };
  };
  const session = { userId: f.user.id, agentId: f.agent.id, teamScope };
  const handler = f.load("src/pages/api/queues/tasks/taskDeleteReminder.ts", {
    "@/lib/flags": { HTPR_11184_TASK_DELETE_TEAM_SCOPE_FLAG: FLAG, ...stubFlags({ [FLAG]: flag }) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => session },
    "@/lib/auth/session": { SESSION_COOKIE: "ht_session", verifySession: () => ({ id: f.user.id, agentId: f.agent.id }) },
    "@/lib/constants": { default: { TaskDeletePrefixKey: "delete-" } },
    "../taskDeleteQueue": { scheduleTaskDeleteJob: async (_key, id) => { scheduled.push(id); } },
  }).default;
  const res = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({
    url: "/api/queues/tasks/taskDeleteReminder", method: "POST", headers: {}, cookies: {},
    body: { taskId, agentId: f.agent.id },
  }, res);
  return { status: res.statusCode, trashed, scheduled };
}

test("a team-scoped agent cannot trash a task on another team's board it belongs to", async () => {
  assert.deepEqual(await trash(OTHER_TEAM_TASK), { status: 404, trashed: [], scheduled: [] });
});

test("a team-scoped agent still trashes a task on its own team's board", async () => {
  assert.deepEqual(await trash(OWN_TEAM_TASK), {
    status: 200, trashed: [OWN_TEAM_TASK], scheduled: [OWN_TEAM_TASK],
  });
});

test("an agent without a team scope still trashes a task on any board it belongs to", async () => {
  assert.deepEqual(await trash(OTHER_TEAM_TASK, { teamScope: null }), {
    status: 200, trashed: [OTHER_TEAM_TASK], scheduled: [OTHER_TEAM_TASK],
  });
});

test("switching the flag off restores the unscoped lookup", async () => {
  assert.deepEqual(await trash(OTHER_TEAM_TASK, { flag: false }), {
    status: 200, trashed: [OTHER_TEAM_TASK], scheduled: [OTHER_TEAM_TASK],
  });
});
