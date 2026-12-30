const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { load } = require("./task-route-loader.cjs");

const USER_ID = 6;
const TASK_ID = 42;
const TEAM_SCOPE = { teamId: "team-a" };
const userRow = { id: USER_ID, email: "owner@example.invalid", displayName: "Owner", photoURL: null };

class NextResponse {
  static json(body, init) {
    return Response.json(body, { status: init?.status ?? 200 });
  }
}

function draftRow({ ownerId = USER_ID, members = [], ...overrides } = {}) {
  return {
    id: 1, taskId: TASK_ID, userId: USER_ID, type: "Comment", content: "<p>Body</p>",
    task: { projectId: 15, ticketNumber: "HTPR-42", project: { ownerId, members } },
    ...overrides,
  };
}

function harness({ draft = draftRow(), readUser = () => userRow, owner = { userId: 9 }, ctx = {}, enforced = false, allowed = true } = {}) {
  const started = [], draftQueries = [], comments = [], accessChecks = [];
  let gate;
  const { POST } = load("src/lib/mcp/operations/drafts/[draft_id]/publish/operation.ts", {
    "next/server": { NextResponse, NextRequest: class {} },
    "@/lib/prisma": {
      default: {
        drafts: {
          findUnique: async (args) => {
            started.push("draft");
            draftQueries.push(args);
            await gate;
            return draft;
          },
        },
        user: {
          findUnique: async () => {
            started.push("user");
            await gate;
            return readUser();
          },
        },
        task: { findUnique: async () => owner },
      },
    },
    "@/lib/agents/writing": { AgentWritingError: class extends Error {}, agentWritingDetails: () => ({}) },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (fn) => fn,
      validateMcpRouteAuth: async () => ({ user: { id: USER_ID }, agentId: null, teamScope: null, ...ctx }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => enforced, recordAgentBoardScopeMiss: () => {} },
    "@/lib/auth/session": { signSession: () => "", SESSION_COOKIE: "ht_session" },
    "@/lib/auth/slimUserCookie": { slimUserForCookie: (value) => value },
    "@/utils/controllers/tasks/assertTaskAccess": {
      userCanAccessTask: async (...args) => {
        accessChecks.push(args);
        return allowed;
      },
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/comments/createCommentService": {
      createCommentService: async (input) => {
        comments.push(input);
        return { id: 9 };
      },
    },
    "@/utils/controllers/urls/extractUrlsFromContent": {
      persistUrlsForComment: async () => {},
      persistUrlsForDescription: async () => {},
    },
  });
  return {
    started, draftQueries, comments, accessChecks,
    hold() {
      let release;
      gate = new Promise((resolve) => { release = resolve; });
      return release;
    },
    async publish() {
      const response = await POST({}, { params: Promise.resolve({ draft_id: "1" }) });
      return { status: response.status, body: await response.json() };
    },
  };
}

test("the draft lookup reads only the task fields and the caller's membership", async () => {
  const h = harness();
  assert.equal((await h.publish()).status, 200);
  assert.equal(h.draftQueries.length, 1);
  assert.equal(h.draftQueries[0].relationLoadStrategy, "join");
  assert.deepEqual(h.draftQueries[0].include, {
    task: {
      select: {
        projectId: true,
        ticketNumber: true,
        project: {
          select: {
            ownerId: true,
            members: { where: { userId: USER_ID }, select: { userId: true }, take: 1 },
          },
        },
      },
    },
  });
});

test("draft and user reads both start before either settles", async () => {
  const h = harness();
  const release = h.hold();
  const pending = h.publish();
  await nextTurn();
  const startedWhileHeld = [...h.started].sort();
  const commentsWhileHeld = h.comments.length;
  release();
  const { status, body } = await pending;
  assert.deepEqual(startedWhileHeld, ["draft", "user"]);
  assert.equal(commentsWhileHeld, 0);
  assert.equal(status, 200);
  assert.equal(body.message, "Draft published - comment added to HTPR-42");
  assert.equal(h.started.length, 2);
  assert.deepEqual(h.comments[0].currentUser, userRow);
  assert.equal(h.comments[0].ownerId, 9);
});

for (const [userState, readUser] of [
  ["rejected", () => { throw new Error("user read failed"); }],
  ["missing", () => null],
]) {
  for (const [label, options, status, error] of [
    ["a missing draft", { draft: null }, 404, "Draft not found"],
    ["denied board access", { draft: draftRow({ ownerId: 9 }) }, 403, "Permission denied"],
    ["another person's draft", { draft: draftRow({ userId: 9 }) }, 403, "Permission denied"],
    ["a missing task", { owner: null }, 404, "Task not found"],
    ["an unknown draft type", { draft: draftRow({ type: "Other" }) }, 400, "Unknown draft type"],
  ]) {
    test(`${label} beats a ${userState} user read`, async () => {
      const h = harness({ ...options, readUser });
      const result = await h.publish();
      assert.equal(result.status, status);
      assert.equal(result.body.error, error);
      assert.deepEqual(h.comments, []);
    });
  }
}

for (const type of ["Comment", "Description"]) {
  test(`${type} publish reports a missing user once earlier checks pass`, async () => {
    const result = await harness({ draft: draftRow({ type }), readUser: () => null }).publish();
    assert.equal(result.status, 404);
    assert.equal(result.body.error, "User not found");
  });
}

for (const [label, agentId, enforced] of [
  ["an enforced agent with a team scope", "agent-1", true],
  ["a team-scoped token without agent enforcement", null, false],
]) {
  for (const allowed of [true, false]) {
    test(`${label} is checked once and ${allowed ? "publishes" : "refused"}`, async () => {
      const h = harness({ ctx: { agentId, teamScope: TEAM_SCOPE }, enforced, allowed });
      const result = await h.publish();
      assert.equal(result.status, allowed ? 200 : 403);
      assert.deepEqual(h.accessChecks, [[USER_ID, TASK_ID, agentId, TEAM_SCOPE]]);
      assert.equal(h.comments.length, allowed ? 1 : 0);
    });
  }
}
