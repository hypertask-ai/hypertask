const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const ACTOR = 7;
const TARGET = 8;
const TASK_OWNER = 9;
const AGENT_OWNER = 10;
const OUTSIDER = 11;
const BOARD = 15;
const TASK = 42;

const AGENTS = [
  { id: "actor-agent", userId: ACTOR, visibility: "PRIVATE", boards: [] },
  { id: "target-private-agent", userId: TARGET, visibility: "PRIVATE", boards: [BOARD] },
  { id: "team-agent", userId: AGENT_OWNER, visibility: "TEAM", boards: [BOARD] },
  { id: "outsider-agent", userId: OUTSIDER, visibility: "PRIVATE", boards: [] },
];

function response() {
  const result = { status: null, body: null };
  const res = {
    status(code) { result.status = code; return res; },
    setHeader() { return res; },
    json(body) { result.body = body; return res; },
  };
  return { result, res };
}

async function follow({ session = { userId: ACTOR }, body, taskAgentId = null, assignees = [] }) {
  const effects = { followers: [], notifications: [], mentions: [], pushes: [] };
  const task = {
    id: TASK, userId: TASK_OWNER, projectId: BOARD, agentId: taskAgentId, title: "Task", uniqueIndex: 3,
  };
  const members = [ACTOR, TARGET, TASK_OWNER];
  const canOpen = ({ userId, agentId }) =>
    agentId ? AGENTS.find(({ id }) => id === agentId).boards.includes(BOARD) : members.includes(userId);
  const matches = (row, where) =>
    row.userId === where.userId && (where.agentId === undefined || row.agentId === where.agentId);
  const handler = loadModule("src/pages/api/follower/createFollower.ts", {
    "@/lib/auth/desktopCliTokenUser": { logDesktopCliResponse: () => {} },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => session },
    "@/lib/prisma": { default: {
      task: {
        findUnique: async ({ where }) => (where.id === TASK ? task : null),
        findFirst: async ({ where }) => (where.id === TASK && where.project.AND.every(canOpen) ? task : null),
      },
      agent: { findFirst: async ({ where }) => {
        const [own, team] = where.OR;
        return AGENTS.find((agent) => agent.id === where.id && (
          agent.userId === own.userId ||
          (agent.visibility === team.visibility && agent.boards.includes(team.members.some.projectId))
        )) ?? null;
      } },
      assignees: { findFirst: async ({ where }) => assignees.find((row) => matches(row, where)) ?? null },
      follower: {
        findFirst: async ({ where }) => effects.followers.find((row) => matches(row, where)) ?? null,
        create: async ({ data }) => { effects.followers.push(data); return { id: 1, ...data, task }; },
      },
      subscribedDevices: { findMany: async ({ where }) => [{ userId: where.userId }] },
      user: { findFirst: async ({ where }) => ({ displayName: `Person ${where.id}` }) },
    } },
    "@/lib/flags": stubFlags({ "yper4-651-self-follow-quiet": true }),
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: (userId, agentId) => ({ userId, agentId }) },
    "@/utils/controllers/tasks/getSharedTask": {
      checkIfBoardMember: async (userId, projectId) =>
        projectId === BOARD && members.includes(userId) ? 200 : 201,
    },
    "@/utils/controllers/FCM": { sendDataNewCommentFCM: async (push) => { effects.pushes.push(push); } },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": {
      default: async (_userId, _projectId, _taskId, payload) => {
        effects.notifications.push(payload);
        return payload;
      },
    },
    "@/utils/controllers/notifications/createAgentMentionNotification": {
      createAgentMentionNotification: async (mention) => { effects.mentions.push(mention); },
    },
  }).default;
  const { result, res } = response();
  await handler({ method: "POST", headers: {}, body }, res);
  return { ...result, ...effects };
}

function assertNoEffects(result) {
  assert.deepEqual(result.followers, []);
  assert.deepEqual(result.notifications, []);
  assert.deepEqual(result.mentions, []);
  assert.deepEqual(result.pushes, []);
}

for (const field of ["userId", "targetUserId"]) {
  test(`createFollower follows the person named by ${field} and signs as the session user`, async () => {
    const result = await follow({ body: { [field]: TARGET, taskId: TASK, mentionById: ACTOR } });
    assert.equal(result.status, 200);
    assert.deepEqual(result.followers, [
      { userId: TARGET, taskId: TASK, mentionById: ACTOR, agentId: null },
    ]);
    assert.equal(result.notifications.length, 1);
    assert.equal(result.notifications[0].userId, TARGET);
    assert.equal(result.notifications[0].fromUserId, ACTOR);
    assert.deepEqual(result.pushes[0].devices, [{ userId: TARGET }]);
    assert.equal(result.pushes[0].notificationTitle, `Person ${ACTOR} added you to a task`);
  });
}

test("createFollower signs as the session user when mentionById is omitted", async () => {
  const result = await follow({ body: { userId: TARGET, taskId: TASK } });
  assert.equal(result.status, 200);
  assert.equal(result.followers[0].mentionById, ACTOR);
});

test("createFollower refuses a mentionById that names someone else", async () => {
  const person = await follow({ body: { userId: ACTOR, taskId: TASK, mentionById: TARGET } });
  assert.equal(person.status, 403);
  assertNoEffects(person);
  const agent = await follow({
    body: { agentId: "target-private-agent", taskId: TASK, mentionById: TARGET },
    taskAgentId: "target-private-agent",
  });
  assert.equal(agent.status, 403);
  assertNoEffects(agent);
});

test("createFollower hides another person's private agent", async () => {
  const result = await follow({ body: { agentId: "target-private-agent", taskId: TASK } });
  assert.equal(result.status, 404);
  assertNoEffects(result);
});

test("createFollower refuses an outsider or an off-board agent session", async () => {
  for (const session of [{ userId: OUTSIDER }, { userId: ACTOR, agentId: "actor-agent" }]) {
    const result = await follow({ session, body: { userId: TARGET, taskId: TASK } });
    assert.equal(result.status, 404);
    assertNoEffects(result);
  }
});

test("createFollower refuses an outsider before mentioning an agent already on the task", async () => {
  const session = { userId: OUTSIDER };
  const body = { agentId: "outsider-agent", taskId: TASK };
  const owned = await follow({ session, body, taskAgentId: "outsider-agent" });
  assert.equal(owned.status, 404);
  assertNoEffects(owned);
  const assigned = await follow({
    session, body, assignees: [{ userId: OUTSIDER, agentId: "outsider-agent" }],
  });
  assert.equal(assigned.status, 404);
  assertNoEffects(assigned);
});

test("createFollower refuses a target who is not on the board", async () => {
  const result = await follow({ body: { userId: OUTSIDER, taskId: TASK } });
  assert.equal(result.status, 403);
  assertNoEffects(result);
});

test("createFollower ignores the target's agent rows when adding the person", async () => {
  const result = await follow({
    body: { userId: TARGET, taskId: TASK },
    assignees: [{ userId: TARGET, agentId: "target-private-agent" }],
  });
  assert.equal(result.status, 200);
  assert.equal(result.followers[0].userId, TARGET);
});

test("createFollower adds a team agent on the board whose owner is not a board member", async () => {
  const result = await follow({ body: { agentId: "team-agent", taskId: TASK, mentionById: ACTOR } });
  assert.equal(result.status, 200);
  assert.equal(result.followers[0].userId, AGENT_OWNER);
  assert.equal(result.followers[0].agentId, "team-agent");
  assert.equal(result.mentions.length, 1);
  assert.equal(result.mentions[0].mentionedBy, ACTOR);
});

test("createFollower refuses malformed bodies", async () => {
  const bodies = [
    undefined,
    { userId: TARGET },
    { taskId: TASK },
    { userId: { not: 0 }, taskId: TASK },
    { userId: TARGET, targetUserId: ACTOR, taskId: TASK },
    { userId: TARGET, agentId: "team-agent", taskId: TASK },
    { userId: TARGET, taskId: TASK, fromAgentId: "team-agent" },
  ];
  for (const body of bodies) {
    const result = await follow({ body });
    assert.equal(result.status, 400, JSON.stringify(body));
    assertNoEffects(result);
  }
});

function labelBoard(initialLabelIds = []) {
  const rows = initialLabelIds.map((labelId, index) => ({
    id: index + 1, taskId: TASK, labelId, label: { id: labelId, value: labelId },
  }));
  const effects = { activities: [], webhooks: 0, publishes: 0, broadcasts: 0 };
  const tx = {
    $queryRaw: async (strings) =>
      strings.join("?").includes('FROM "TaskLabel"') ? [] : [{ projectId: BOARD }],
    taskLabel: {
      findMany: async () => [...rows],
      create: async ({ data }) => {
        const row = { id: rows.length + 1, ...data, label: { id: data.labelId, value: data.labelId } };
        rows.push(row);
        return row;
      },
      delete: async ({ where }) => { rows.splice(rows.findIndex((row) => row.id === where.id), 1); },
    },
  };
  const handler = loadModule("src/pages/api/labels/assignLabel.ts", {
    "@/lib/prisma": { default: {
      user: { findUnique: async () => ({ id: ACTOR, displayName: "Actor" }) },
      $transaction: async (operation) => operation(tx),
    } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: ACTOR }) },
    "@/lib/mcp/tasks/services": { validateProjectMemberIds: async () => ({ invalidIds: [], error: null }) },
    "@/utils/controllers/activities/createLabelActivity": {
      default: async ({ status }) => { effects.activities.push(status); },
    },
    "@/lib/realtime/server": {
      broadcastBoardChange: async () => { effects.broadcasts += 1; },
      broadcastTaskChange: async () => { effects.broadcasts += 1; },
    },
    "@/lib/agentWebhooks/outbox": {
      persistAgentTaskUpdatedWebhook: async () => { effects.webhooks += 1; return ["delivery"]; },
      publishAgentWebhookDeliveries: async () => { effects.publishes += 1; },
    },
  }).default;
  const post = async (body) => {
    const { result, res } = response();
    await handler({ method: "POST", headers: {}, body: { taskId: TASK, labelId: "bug", ...body } }, res);
    return result;
  };
  return { post, effects, labelIds: () => rows.map((row) => row.labelId) };
}

for (const { intent, initial, final, activity } of [
  { intent: "assign", initial: ["other"], final: ["other", "bug"], activity: "Assigned" },
  { intent: "remove", initial: ["other", "bug"], final: ["other"], activity: "Removed" },
]) {
  test(`assignLabel intent ${intent} changes the task once and then does nothing`, async () => {
    const board = labelBoard(initial);
    const first = await board.post({ intent });
    assert.equal(first.status, 200);
    const afterFirst = structuredClone(board.effects);
    assert.deepEqual(afterFirst, { activities: [activity], webhooks: 1, publishes: 1, broadcasts: 2 });
    const retry = await board.post({ intent });
    assert.equal(retry.status, 200);
    assert.deepEqual(retry.body.map((row) => row.labelId), final);
    assert.deepEqual(board.labelIds(), final);
    assert.deepEqual(board.effects, afterFirst);
  });
}

test("assignLabel without intent still toggles", async () => {
  const board = labelBoard();
  await board.post({});
  assert.deepEqual(board.labelIds(), ["bug"]);
  await board.post({});
  assert.deepEqual(board.labelIds(), []);
  assert.deepEqual(board.effects.activities, ["Assigned", "Removed"]);
});

test("assignLabel refuses an unknown intent and malformed ids", async () => {
  const board = labelBoard(["bug"]);
  for (const body of [{ intent: "toggle" }, { labelId: { not: "" } }, { taskId: "42" }]) {
    assert.equal((await board.post(body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(board.labelIds(), ["bug"]);
  assert.deepEqual(board.effects.activities, []);
});
