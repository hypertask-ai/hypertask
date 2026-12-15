const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const at = (minute) => new Date(`2026-10-30T10:${String(minute).padStart(2, "0")}:00Z`);
const DBNull = Symbol("DbNull");

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function withTimeout(promise, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), 1000);
    }),
  ]).finally(() => clearTimeout(timer));
}

function loadDecisionTasks({ mentions, viewerComments, blockerClears }) {
  const notificationQueries = [];
  const commentQueries = [];
  const viewerDeferred = deferred();
  const blockerDeferred = deferred();
  let bothStartedResolve;
  const bothStarted = new Promise((resolve) => {
    bothStartedResolve = resolve;
  });
  const db = {
    notification: {
      findMany: async (query) => {
        notificationQueries.push(query);
        return mentions;
      },
    },
    comment: {
      findMany: (query) => {
        commentQueries.push(query);
        const index = commentQueries.length - 1;
        if (commentQueries.length === 2) bothStartedResolve();
        if (index === 0) return viewerDeferred.promise;
        if (index === 1) return blockerDeferred.promise;
        throw new Error(`unexpected comment query ${index}`);
      },
    },
  };
  const loaded = loadModule("src/utils/controllers/notifications/decisionTasks.ts", {
    "@/lib/prisma": { __esModule: true, default: db },
    "@prisma/client": { Prisma: { DbNull: DBNull } },
    "@/lib/flags": stubFlags({}),
  });
  return {
    getDecisionComments: loaded.getDecisionComments,
    notificationQueries,
    commentQueries,
    bothStarted,
    resolveViewerComments: viewerDeferred.resolve,
    resolveBlockerClears: blockerDeferred.resolve,
    viewerComments,
    blockerClears,
  };
}

test("getDecisionComments joins mentions and runs viewer and blocker comment checks concurrently", async () => {
  const world = loadDecisionTasks({
    mentions: [
      { taskId: 42, commentId: 105, comment: { text: "<p>Question: ship?</p>", commentText: "Question: ship?", createdAt: at(5) } },
      { taskId: 43, commentId: 106, comment: { text: "<p>Question: deploy?</p>", commentText: "Question: deploy?", createdAt: at(6) } },
    ],
    viewerComments: [{ taskId: 42, createdAt: at(9) }],
    blockerClears: [{ taskId: 43, createdAt: at(1) }],
  });

  const pending = world.getDecisionComments(6, { userId: 6 });
  await withTimeout(world.bothStarted, "both comment queries to start");

  assert.equal(world.notificationQueries.length, 1);
  assert.equal(world.notificationQueries[0].relationLoadStrategy, "join");
  assert.equal(world.commentQueries.length, 2);
  assert.equal(world.commentQueries[0].where.creatorId, 6);
  assert.equal(world.commentQueries[0].where.agentId, null);
  assert.deepEqual(world.commentQueries[0].where.activity, { equals: DBNull });
  assert.deepEqual(world.commentQueries[0].where.taskId, { in: [42, 43] });
  assert.deepEqual(world.commentQueries[1].where.activity, { path: ["data", "blockerCleared"], equals: true });
  assert.deepEqual(world.commentQueries[1].where.taskId, { in: [42, 43] });

  world.resolveViewerComments(world.viewerComments);
  world.resolveBlockerClears(world.blockerClears);

  const decisions = await pending;
  assert.deepEqual([...decisions.keys()], [43]);
  assert.equal(decisions.get(43).commentId, 106);
});

test("getDecisionComments returns an empty map without querying comments when there are no candidates", async () => {
  const commentQueries = [];
  const loaded = loadModule("src/utils/controllers/notifications/decisionTasks.ts", {
    "@/lib/prisma": {
      __esModule: true,
      default: {
        notification: {
          findMany: async () => [],
        },
        comment: {
          findMany: (query) => {
            commentQueries.push(query);
            return Promise.resolve([]);
          },
        },
      },
    },
    "@prisma/client": { Prisma: { DbNull: DBNull } },
    "@/lib/flags": stubFlags({}),
  });

  const decisions = await loaded.getDecisionComments(6, { userId: 6 });

  assert.equal(decisions instanceof Map, true);
  assert.equal(decisions.size, 0);
  assert.equal(commentQueries.length, 0);
});

test("getUserDrafts joins drafts and keeps only accessible Normal-status drafts", async () => {
  const draftQueries = [];
  const drafts = [
    { id: 1, task: { id: 11, projectId: 15, status: "Normal" } },
    { id: 2, task: { id: 12, projectId: 99, status: "Normal" } },
    { id: 3, task: { id: 13, projectId: 15, status: "Done" } },
  ];
  const loaded = loadModule("src/utils/controllers/drafts/getUserDrafts.ts", {
    "@/lib/prisma": {
      __esModule: true,
      default: {
        drafts: {
          findMany: async (query) => {
            draftQueries.push(query);
            return drafts;
          },
        },
      },
    },
    "@/utils/controllers/notifications/getAccessibleProjectIds": {
      getInboxAccessibleProjectIds: async () => [15],
    },
  });

  const result = await loaded.default(6);

  assert.equal(draftQueries.length, 1);
  assert.equal(draftQueries[0].relationLoadStrategy, "join");
  assert.deepEqual(draftQueries[0].where, { userId: 6, type: "Comment", content: { notIn: ["", "<p></p>"] } });
  assert.deepEqual(draftQueries[0].orderBy, { updatedAt: "desc" });
  assert.deepEqual(result.map((draft) => draft.id), [1]);
});
