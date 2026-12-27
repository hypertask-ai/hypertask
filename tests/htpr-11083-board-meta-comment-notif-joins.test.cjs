const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { enforcedScope } = require("./helpers/agent-board-scope.cjs");

function recordingRead(result) {
  const queries = [];
  return {
    queries,
    read: async (query) => {
      queries.push(query);
      return result;
    },
  };
}

function loadBoardMetadata(project) {
  const { queries, read } = recordingRead(project);
  const { getProjectForValidation } = loadModule("src/lib/boardRouteMetadata.ts", {
    "server-only": {},
    react: { cache: (load) => load },
    "@/lib/prisma": { default: { project: { findFirst: read } } },
    "@/utils/controllers/projects/getAllIncludes": {
      projectContentAccessWhere: (userId) => ({ ownerId: userId }),
      savedViewBoardAccessWhere: (userId) => ({ ownerId: userId }),
    },
  });
  return { getProjectForValidation, queries };
}

const board = { id: 15, title: "Board", teamId: "team-1", team: { id: "team-1", title: "Team" } };

for (const viewSlug of [undefined, null, ""]) {
  test(`board metadata skips the saved view read for view slug ${JSON.stringify(viewSlug)}`, async () => {
    const { getProjectForValidation, queries } = loadBoardMetadata(board);

    assert.deepEqual(await getProjectForValidation(6, "15", viewSlug), {
      success: true,
      project: { ...board, viewTitle: null },
    });
    assert.equal(queries.length, 1);
    assert.equal(queries[0].relationLoadStrategy, "join");
    assert.deepEqual(queries[0].where, { id: 15, ownerId: 6 });
    assert.equal("project_view" in queries[0].select, false);
  });
}

test("board metadata joins the requested saved view and keeps its access filter", async () => {
  const { getProjectForValidation, queries } = loadBoardMetadata({
    ...board,
    project_view: { allViews: [{ title: "Shipping" }] },
  });

  const result = await getProjectForValidation(6, "15", "shipping");

  assert.equal(result.project.viewTitle, "Shipping");
  assert.equal(queries[0].relationLoadStrategy, "join");
  assert.deepEqual(queries[0].select.project_view.select.allViews, {
    where: {
      slug: "shipping",
      OR: [
        { visibility: "Public", project_view: { project: { ownerId: 6 } } },
        { userId: 6 },
      ],
    },
    select: { title: true },
    take: 1,
  });
});

test("comment notifications join each assigned and following agent", async () => {
  const assignees = recordingRead([{ agentId: "agent-a", agent: { id: "agent-a", userId: 40 } }]);
  const followers = recordingRead([{ agentId: "agent-b", agent: { id: "agent-b", userId: 41 } }]);
  const created = [];
  const { createNotificationForComment } = loadModule("src/utils/controllers/comments/commentNotifications.ts");

  await createNotificationForComment(
    {
      prisma: {
        assignees: { findMany: assignees.read },
        follower: { findMany: followers.read },
        notification: { createMany: async ({ data }) => created.push(...data) },
      },
      checkRemindersAndCreateNotifications: async () => {},
      broadcastInboxChange: async () => {},
    },
    { id: 99, projectId: 15, userId: 8 },
    { id: 501 },
    7,
    [],
  );

  assert.deepEqual(created.map(({ agentId, userId }) => [agentId, userId]), [["agent-a", 40], ["agent-b", 41]]);
  for (const { queries } of [assignees, followers]) {
    assert.equal(queries.length, 1);
    assert.equal(queries[0].relationLoadStrategy, "join");
  }
});

test("comment emails join each recipient's settings and respect the opt-out", async () => {
  const users = recordingRead([
    { id: 11, email: "on@example.invalid", displayName: "On", UserSetting: { notification: true } },
    { id: 12, email: "off@example.invalid", displayName: "Off", UserSetting: { notification: false } },
  ]);
  const sent = [];
  const { sendCommentEmails } = loadModule("src/utils/controllers/comments/commentNotifications.ts");

  await sendCommentEmails(
    {
      prisma: { user: { findMany: users.read } },
      shouldNotify: async () => true,
      sendEmailNotification: async (_type, { recipient }) => {
        sent.push(recipient);
        return true;
      },
    },
    {
      task: { id: 99, projectId: 15, uniqueIndex: 4, title: "Task" },
      text: "Hello",
      creatorId: 7,
      currentUser: { id: 7, displayName: "Sender" },
      recipientUserIds: [11, 12, 13],
      mentionedUserIds: new Set([13]),
    },
  );

  assert.deepEqual(sent, ["on@example.invalid"]);
  assert.equal(users.queries.length, 1);
  assert.equal(users.queries[0].relationLoadStrategy, "join");
  assert.deepEqual(users.queries[0].where, { id: { in: [11, 12] } });
});

function loadRemoveRelation(relation) {
  const { queries, read } = recordingRead(relation);
  const removed = [];
  const broadcasts = [];
  const { POST } = loadModule("src/lib/api/task-writes/remove-relation.ts", {
    "@/lib/auth/agentScope": enforcedScope,
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6, source: "better-auth" }) },
    "@/lib/auth/session": { SESSION_COOKIE: "ht_session", verifySession: () => null },
    "@/lib/prisma": { default: { taskRelations: { findFirst: read } } },
    "@/lib/realtime/server": { broadcastBoardChange: async (projectId) => broadcasts.push(projectId) },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "@/utils/controllers/tasks/removeRelatedTask": {
      removeRelatedTask: async (relationId) => {
        removed.push(relationId);
        return { status: 200, json: { id: relationId } };
      },
    },
  });
  const post = () => POST({ headers: new Headers(), json: async () => ({ relationId: 9 }) });
  return { post, queries, removed, broadcasts };
}

test("removing a relation joins both tickets and updates both boards", async () => {
  const { post, queries, removed, broadcasts } = loadRemoveRelation({
    sourceTask: { projectId: 15 },
    targetTask: { projectId: 16 },
  });

  assert.equal((await post()).status, 200);
  assert.deepEqual(removed, [9]);
  assert.deepEqual(broadcasts, [15, 16]);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
  assert.deepEqual(queries[0].where, {
    id: 9,
    sourceTask: { project: { ownerId: 6 } },
    targetTask: { project: { ownerId: 6 } },
  });
});

test("a relation outside the caller's boards is not removed", async () => {
  const { post, removed } = loadRemoveRelation(null);

  assert.equal((await post()).status, 404);
  assert.deepEqual(removed, []);
});
