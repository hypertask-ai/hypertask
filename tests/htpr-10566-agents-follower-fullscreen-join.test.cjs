const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }

function loadAgentsRoute({ board, user, boardPromise, userPromise } = {}) {
  const calls = { agentArgs: [], oauthArgs: [], boardReads: 0, userReads: 0 };
  const prisma = {
    team: { findFirst: async () => ({ id: "team-1" }) },
    agent: {
      findMany: async (args) => {
        calls.agentArgs.push(args);
        const createdAt = new Date("2026-01-01T00:00:00.000Z");
        return [{ id: "agent-1", displayName: "Agent One", visibility: "TEAM", photoURL: null, createdAt, revokedAt: null, crossTeamHomeTeamId: null, crossTeamAccessGranted: null, userId: 6, mcpTokenJti: null, mcpTokenExpiresAt: null, permissions: null, runtimeType: "EXTERNAL", prompt: null, modelOptionId: null, heartbeatAt: null, byokApiKeys: [], members: [] }];
      },
    },
    comment: { groupBy: async () => [] },
    oAuthAuthorizationCode: { findMany: async (args) => { calls.oauthArgs.push(args); return []; } },
    user: { findUnique: async () => { calls.userReads += 1; return userPromise ? userPromise : (user ?? null); } },
  };
  const route = loadModule("src/app/api/agents/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/flags": { ...stubFlags({}), isOwnerOrQaUserId: async () => true },
    "@/lib/agents/crossTeam": { crossTeamAgentsEnabled: async () => false, ownerTeamWhere: () => ({}) },
    "@/lib/agents/maskAgentProviderKey": { maskAgentProviderKey: () => null },
    "@/lib/mcp/auth": {},
    "@/utils/controllers/agents/boardMembers": {
      getAccessibleAgentBoard: async () => { calls.boardReads += 1; return boardPromise ? boardPromise : (board ?? null); },
    },
    "@/utils/controllers/agents/teamScope": { getAgentTeamId: () => "team-1" },
    "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: async () => true },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "@/utils/controllers/agents/ensureDefaultTeamAgent": { ensureDefaultTeamAgent: async () => ({ id: "agent-1", created: false }), lockTeamAgentSeed: async () => {} },
  });
  return { route, calls };
}

const agentBody = () => new NextRequest("https://app.hypertask.ai/api/agents", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ displayName: "Agent", projectId: 15 }),
});

test("agents GET joins agent list and OAuth fallback queries", async () => {
  const { route, calls } = loadAgentsRoute();
  const response = await route.GET(new NextRequest("https://app.hypertask.ai/api/agents?teamId=team-1"));
  assert.equal(response.status, 200);
  assert.equal(calls.agentArgs[0].relationLoadStrategy, "join");
  assert.equal(calls.oauthArgs[0].relationLoadStrategy, "join");
});

test("agents POST overlaps board and user reads and keeps error precedence", async () => {
  const boardGate = deferred();
  const userGate = deferred();
  const concurrent = loadAgentsRoute({ boardPromise: boardGate.promise, userPromise: userGate.promise });
  const pending = concurrent.route.POST(agentBody());
  await tick();
  await tick();
  assert.equal(concurrent.calls.boardReads, 1);
  assert.equal(concurrent.calls.userReads, 1);
  boardGate.resolve(null);
  userGate.resolve(null);
  const boardMiss = await pending;
  assert.equal(boardMiss.status, 404);
  assert.equal((await boardMiss.json()).error, "Board not found");
  const teamless = loadAgentsRoute({ board: { id: 15, teamId: null }, user: { email: "a@b.c" } });
  const teamResponse = await teamless.route.POST(agentBody());
  assert.equal(teamResponse.status, 400);
  assert.equal((await teamResponse.json()).error, "Agents require a team board");
  const missingUser = loadAgentsRoute({ board: { id: 15, teamId: "team-1" }, user: null });
  const userResponse = await missingUser.route.POST(agentBody());
  assert.equal(userResponse.status, 404);
  assert.equal((await userResponse.json()).error, "User not found");
});

function loadFollower() {
  const calls = { agent: [], assignees: [], follower: [], create: [], user: [] };
  const db = {
    task: { findUnique: async () => ({ userId: 1, projectId: 9, agentId: null }) },
    agent: { findFirst: async (args) => { calls.agent.push(args); return { id: "a1", userId: 5 }; } },
    assignees: { findFirst: async (args) => { calls.assignees.push(args); return null; } },
    follower: {
      findFirst: async (args) => { calls.follower.push(args); return null; },
      create: async (args) => { calls.create.push(args); return { id: 2, task: { projectId: 9, title: "Task", uniqueIndex: 3 } }; },
    },
    subscribedDevices: { findMany: async () => [] },
    user: { findFirst: async (args) => { calls.user.push(args); return { displayName: "Mentioner" }; } },
  };
  const { createFollowerService } = loadModule("src/utils/controllers/followers/createFollowerService.ts", {
    "@/lib/prisma": { default: db },
    "@/utils/controllers/tasks/getSharedTask": { checkIfBoardMember: async () => 200 },
    "@/utils/controllers/FCM": { sendDataNewCommentFCM: async () => {} },
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: async () => null },
    "@/utils/controllers/notifications/createAgentMentionNotification": { createAgentMentionNotification: async () => {} },
    "@/lib/flags": stubFlags({ "yper4-651-self-follow-quiet": false }),
    "@/lib/flags/definitions/yper4-651-self-follow-quiet": { YPER4_651_SELF_FOLLOW_QUIET_FLAG: "yper4-651-self-follow-quiet" },
  });
  return { run: createFollowerService, calls };
}

test("createFollowerService narrows selects and joins follower task load", async () => {
  const human = loadFollower();
  assert.equal((await human.run({ userId: 5, taskId: 4, mentionById: 7 })).status, 200);
  assert.deepEqual(human.calls.assignees[0].select, { id: true });
  assert.deepEqual(human.calls.follower[0].select, { id: true });
  assert.equal(human.calls.create[0].relationLoadStrategy, "join");
  assert.deepEqual(human.calls.user[0].select, { displayName: true });
  const agent = loadFollower();
  assert.equal((await agent.run({ taskId: 4, mentionById: 7, agentId: "a1" })).status, 200);
  assert.deepEqual(agent.calls.agent[0].select, { id: true, userId: true });
});

test("createFullScreenTaskAndReturn narrows reads and joins task with description", async () => {
  const calls = { section: [], firstTask: [], task: [], descriptionReads: 0 };
  const prisma = {
    section: { findFirst: async (args) => { calls.section.push(args); return { id: 9, section_title: "Todo" }; } },
    task: {
      findFirst: async (args) => { calls.firstTask.push(args); return { id: 1, ranking: "a" }; },
      findUnique: async (args) => { calls.task.push(args); return { id: 42, project: { id: 15 }, description_: { content: "" } }; },
    },
    description: { findUnique: async () => { calls.descriptionReads += 1; return { content: "" }; } },
  };
  const { createFullScreenTaskAndReturn } = loadModule("src/lib/api/task-writes/create-fullscreen.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/utils/controllers/tasks/create": { default: async () => ({ status: 200, json: { id: 42 } }) },
    "@/utils/generateRank": { default: () => "rank" },
    "@/utils/controllers/logs/quietPersonalLog": { logPersonal: async () => {} },
  });
  const result = await createFullScreenTaskAndReturn(15, 6, 1, "Title", { id: 6 });
  assert.equal(result.error, false);
  assert.equal(result.newTask.description_.content, "");
  assert.deepEqual(calls.section[0].select, { id: true, section_title: true });
  assert.deepEqual(calls.firstTask[0].select, { id: true, ranking: true });
  assert.equal(calls.task[0].relationLoadStrategy, "join");
  assert.deepEqual(calls.task[0].include, { project: true, description_: true });
  assert.equal(calls.descriptionReads, 0);
});

test("changeProjectPrefix joins project tasks load", async () => {
  const calls = { findUnique: [] };
  let firstRead = 0;
  const tx = {
    $executeRaw: async () => undefined,
    project: {
      findFirst: async () => { firstRead += 1; return firstRead === 1 ? { id: 15, teamId: "t1", uniqueIdentifier: "OLD" } : null; },
      update: async () => ({}),
      findUnique: async (args) => { calls.findUnique.push(args); return { id: 15, uniqueIdentifier: "HTP", tasks: [] }; },
    },
    projectPrefixAlias: { upsert: async () => ({}) },
  };
  const update = loadModule("src/utils/controllers/projects/update.ts", {
    "@prisma/client": { SortingMode: {} },
    "@/lib/prisma": { default: { $transaction: async (callback) => callback(tx) } },
    "@/lib/projectPrefix": { normalizeProjectPrefix: (value) => value },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "../turbopuffer/turbopufferHelper": { upsertTaskToTurbopuffer: async () => {}, upsertAllCommentsToTurbopuffer: async () => {} },
    "@vercel/functions": { waitUntil: () => {} },
  });
  const response = await update.changeProjectPrefix(15, "HTP", { id: 6 });
  assert.equal(response.status, 200);
  assert.equal(calls.findUnique[0].relationLoadStrategy, "join");
});
