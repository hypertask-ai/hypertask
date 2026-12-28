const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const accessStub = {
  "@/utils/controllers/projects/getAllIncludes": {
    projectContentAccessWhere: (userId) => ({ accessUserId: userId }),
  },
};

function savedRow(id, taskId, commentTaskId) {
  return {
    id,
    taskId,
    task: { id: taskId, title: `Task ${taskId}` },
    comment:
      commentTaskId === null
        ? null
        : { taskId: commentTaskId, creator: { id: 1 } },
  };
}

function loadSavedContent(file, savedContentFindMany, projectFindMany) {
  const calls = { savedContent: [], project: [] };
  const loaded = loadModule(file, {
    "@/lib/prisma": {
      __esModule: true,
      default: {
        savedContent: {
          findMany: (query) => {
            calls.savedContent.push(query);
            return savedContentFindMany(query, calls.savedContent.length);
          },
        },
        project: {
          findMany: (query) => {
            calls.project.push(query);
            return projectFindMany(query);
          },
        },
      },
    },
    ...accessStub,
    "@/lib/flags": stubFlags({ "htpr-11146-hide-trashed-nested": true }),
  });
  return { ...loaded, calls };
}

test("getAllStarred runs starred tasks and project ids in parallel, joins relations and filters pins", async () => {
  const starredDeferred = Promise.withResolvers();
  const projectsDeferred = Promise.withResolvers();
  const pinnedDeferred = Promise.withResolvers();
  const starredRows = [savedRow(1, 10, null), savedRow(2, 11, null)];
  const pinnedRows = [savedRow(3, 20, 20), savedRow(4, 21, 999)];

  const { getAllStarred, calls } = loadSavedContent(
    "src/utils/controllers/savedContent/getAllStarred.ts",
    (_query, callIndex) =>
      callIndex === 1 ? starredDeferred.promise : pinnedDeferred.promise,
    () => projectsDeferred.promise,
  );

  const pending = getAllStarred(55);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(calls.savedContent.length, 1);
  assert.equal(calls.project.length, 1);

  starredDeferred.resolve(starredRows);
  projectsDeferred.resolve([{ id: 7 }]);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(calls.savedContent.length, 2);

  pinnedDeferred.resolve(pinnedRows);
  const result = await pending;

  assert.equal(result.status, 200);
  assert.deepEqual(result.json, {
    pinnedComments: [pinnedRows[0]],
    starredTasks: starredRows,
  });

  const [starredQuery, pinnedQuery] = calls.savedContent;
  assert.equal(starredQuery.relationLoadStrategy, "join");
  assert.equal(pinnedQuery.relationLoadStrategy, "join");
  assert.equal(starredQuery.where.userId, 55);
  assert.equal(starredQuery.where.commentId, null);
  assert.equal(starredQuery.where.type, "Private");
  assert.equal(starredQuery.where.task.status.not, "Deleted");
  assert.deepEqual(starredQuery.where.task.project, { accessUserId: 55 });
  assert.equal("task" in starredQuery.include, true);
  assert.equal(starredQuery.orderBy.task.updatedAt, "desc");
  assert.equal(pinnedQuery.where.userId, 55);
  assert.equal(pinnedQuery.where.agentId, null);
  assert.deepEqual(pinnedQuery.where.commentId, { not: null });
  assert.deepEqual(pinnedQuery.where.projectId, { in: [7] });
  assert.equal(pinnedQuery.where.type, "Private");
  assert.deepEqual(pinnedQuery.where.task.project, { accessUserId: 55 });
  assert.equal("comment" in pinnedQuery.include, true);
  assert.equal(pinnedQuery.orderBy.task.updatedAt, "desc");
});

test("getAllStarred skips the pinned comments query when the user has no projects", async () => {
  const starredRows = [savedRow(1, 10, null)];
  const { getAllStarred, calls } = loadSavedContent(
    "src/utils/controllers/savedContent/getAllStarred.ts",
    () => Promise.resolve(starredRows),
    () => Promise.resolve([]),
  );

  const result = await getAllStarred(55);

  assert.equal(calls.savedContent.length, 1);
  assert.equal(calls.savedContent[0].relationLoadStrategy, "join");
  assert.deepEqual(result, {
    status: 200,
    json: {
      pinnedComments: [],
      starredTasks: starredRows,
    },
  });
});

test("getAllPinned runs personal and team pins in parallel after project ids and joins relations", async () => {
  const personalDeferred = Promise.withResolvers();
  const teamDeferred = Promise.withResolvers();
  const personalRows = [savedRow(1, 20, 20), savedRow(2, 21, 999)];
  const teamRows = [savedRow(3, 30, 30), savedRow(4, 31, null)];

  const { getAllPinned, calls } = loadSavedContent(
    "src/utils/controllers/savedContent/getAllPinned.ts",
    (_query, callIndex) =>
      callIndex === 1 ? personalDeferred.promise : teamDeferred.promise,
    () => Promise.resolve([{ id: 7 }, { id: 8 }]),
  );

  const pending = getAllPinned(55);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(calls.project.length, 1);
  assert.equal(calls.savedContent.length, 2);

  personalDeferred.resolve(personalRows);
  teamDeferred.resolve(teamRows);
  const result = await pending;

  assert.deepEqual(result, {
    status: 200,
    json: {
      personalPins: [personalRows[0]],
      teamPins: [teamRows[0]],
    },
  });

  const [personalQuery, teamQuery] = calls.savedContent;
  assert.equal(personalQuery.relationLoadStrategy, "join");
  assert.equal(teamQuery.relationLoadStrategy, "join");
  assert.equal(personalQuery.where.userId, 55);
  assert.deepEqual(personalQuery.where.commentId, { not: null });
  assert.deepEqual(personalQuery.where.projectId, { in: [7, 8] });
  assert.deepEqual(personalQuery.where.task.project, { accessUserId: 55 });
  assert.equal(personalQuery.where.type, "Public");
  assert.equal("comment" in personalQuery.include, true);
  assert.equal(personalQuery.orderBy.task.updatedAt, "desc");
  assert.deepEqual(teamQuery.where.userId, { not: 55 });
  assert.deepEqual(teamQuery.where.commentId, { not: null });
  assert.deepEqual(teamQuery.where.projectId, { in: [7, 8] });
  assert.deepEqual(teamQuery.where.task.project, { accessUserId: 55 });
  assert.equal(teamQuery.where.type, "Public");
  assert.equal("comment" in teamQuery.include, true);
  assert.equal(teamQuery.orderBy.task.updatedAt, "desc");
});

test("getAllPinned skips both pin queries when the user has no projects", async () => {
  const { getAllPinned, calls } = loadSavedContent(
    "src/utils/controllers/savedContent/getAllPinned.ts",
    () => {
      throw new Error("savedContent.findMany must not run without projects");
    },
    () => Promise.resolve([]),
  );

  const result = await getAllPinned(55);

  assert.equal(calls.project.length, 1);
  assert.equal(calls.savedContent.length, 0);
  assert.deepEqual(result, {
    status: 200,
    json: {
      personalPins: [],
      teamPins: [],
    },
  });
});
