const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadProcessMentions(prisma) {
  return loadModule("src/utils/controllers/comments/processMentions.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/httpClient": { postJsonWithResponse: async () => {} },
    "@/lib/configs/taskDetail.config": { default: {} },
    "@/lib/auth/session": { SESSION_COOKIE: "session", signSession: () => "signed" },
    "@/utils/helperFunctions/multiPages/multipages.functions": {
      extractTipTapContent: () => ({ mentions: ["7"], agentMentions: [] }),
      stripBlockquoteContent: (text) => text,
    },
    "../notifications/sendMentionEmail": { sendMentionEmail: async () => true },
    "@/utils/controllers/projects/getProjectMembers": {},
    "@/utils/controllers/followers/createFollowerService": {
      createFollowerService: async () => ({ status: 201 }),
    },
  }).processMentionsFromCommentText;
}

for (const [actor, fromAgentId, actorId] of [
  ["user", null, 6],
  ["agent", "agent-1", "agent-1"],
]) {
  test(`mentions read the task and the ${actor} author at the same time`, async () => {
    const started = [];
    const { promise: released, resolve: release } = Promise.withResolvers();
    const read = (name, result) => async ({ where }) => {
      started.push([name, where.id]);
      await released;
      return result;
    };
    const processMentions = loadProcessMentions({
      task: { findUnique: read("task", { title: "Ticket", uniqueIndex: 1 }) },
      user: { findUnique: read("user", { displayName: "Author" }) },
      agent: { findUnique: read("agent", { displayName: "Author" }) },
    });

    const pending = processMentions({
      text: "Hello",
      commentId: 44,
      taskId: 91,
      projectId: 15,
      mentionedBy: 6,
      fromAgentId,
    });
    await new Promise(setImmediate);
    const startedBeforeRelease = [...started];
    release();
    await pending;

    assert.deepEqual(startedBeforeRelease, [["task", 91], [actor, actorId]]);
    assert.deepEqual(started, startedBeforeRelease);
  });
}

test("leaving a missing team joins the owner read and removes nothing", async () => {
  const queries = [];
  const refuseRemoval = { deleteMany: async () => assert.fail("a missing team must not remove rows") };
  const tx = {
    team: {
      findUnique: async (query) => {
        queries.push(query);
        return null;
      },
    },
    member_Team: refuseRemoval,
    assignees: refuseRemoval,
    follower: refuseRemoval,
    member: refuseRemoval,
  };
  const { leaveTeam } = loadModule("src/utils/controllers/teams/leave.ts", {
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } },
    "@/lib/syncSeatBilling": {
      mutateAndSyncSeatBilling: async (_teamId, mutate) => mutate(() => {}),
    },
    "../projects/getFirst": { default: async () => assert.fail("a missing team must not load a board") },
  });

  assert.deepEqual(await leaveTeam("team-1", 8, 6), {
    status: 404,
    json: { message: "Team not found" },
  });
  assert.deepEqual(queries, [
    {
      relationLoadStrategy: "join",
      where: { id: "team-1" },
      select: { googleAccount: { select: { userId: true } } },
    },
  ]);
});
