const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const prismaClient = require("@prisma/client");

const noop = async () => {};
const noCount = async () => ({ count: 0 });
const noRows = async () => [];

function loadMover(prisma, extra = {}) {
  return load("src/utils/controllers/tasks/moveToDifferentBoard.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@prisma/client": prismaClient,
    "@/utils/generateRank": { __esModule: true, default: () => "rank" },
    "./getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 1 },
    "@/utils/controllers/tasks/duedateQueue": { cancelDueDateJob: noop, scheduleDueDateJob: noop },
    "date-fns": { subMinutes: (date) => date },
    "@/utils/controllers/tasks/single": {
      TASK_IDENTITY_CONFLICT_CODE: "TASK_IDENTITY_CONFLICT",
      updateTaskSingle: async () => ({ status: 500, json: {} }),
    },
    "@/lib/api/errorMessage": { toErrorMessage: (_body, fallback) => fallback },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/projects/archivedBoardTickets": { archivedBoardTicketRefusal: async () => null },
    "../turbopuffer/turbopufferHelper": { upsertPageToTurbopuffer: noop },
    ...extra,
  });
}

test("nested task loading joins subtasks", async () => {
  const queries = [];
  const mover = loadMover({
    task: {
      findUnique: async (query) => {
        queries.push(query);
        return null;
      },
    },
  });
  assert.equal(await mover.getTaskWithNestedSubtasks(20), null);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
});

test("duplicateTags joins label loads", async () => {
  const queries = [];
  const mover = loadMover({
    taskLabel: {
      findMany: async (query) => {
        queries.push(query);
        return [];
      },
    },
  });
  await mover.duplicateTags(20, 2);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
});

test("moveTaskToDifferentBoard joins page queries, selects ranking, reuses section title, and batches related updates", async () => {
  const tree = {
    20: { id: 20, projectId: 1, userId: 7, parentTaskId: null, subTasks: [{ id: 21, subTasks: [] }] },
    21: { id: 21, projectId: 1, userId: 7, parentTaskId: 20, subTasks: [{ id: 22, subTasks: [] }] },
    22: { id: 22, projectId: 1, userId: 7, parentTaskId: 21, subTasks: [] },
  };
  const taskQueries = [];
  const rankingQueries = [];
  const pageQueries = [];
  const sectionQueries = [];
  const estimateWrites = [];
  const priorityWrites = [];
  const savedContentWrites = [];
  const mutations = [];

  const tx = {
    $queryRaw: async () => [],
    page: {
      findMany: async (query) => {
        pageQueries.push(query);
        if (query.where.links?.some) return [{ id: 100, parentPageId: null }];
        if (query.where.id?.in) {
          return [{ id: 100, projectId: 1, links: [{ taskId: 20, removedAt: null }] }];
        }
        return [];
      },
      updateMany: noCount,
    },
  };

  const prisma = {
    $transaction: async (callback) => callback(tx),
    task: {
      findUnique: async (query) => {
        taskQueries.push(query);
        if (query.select?.waitingOnUserId !== undefined) return null;
        const cached = tree[query.where.id];
        if (!cached) return null;
        const clone = (node) => ({
          ...node,
          subTasks: (tree[node.id]?.subTasks ?? []).map((child) => clone(tree[child.id])),
        });
        return clone(cached);
      },
      findFirst: async (query) => {
        rankingQueries.push(query);
        return null;
      },
      update: async () => ({}),
    },
    project: {
      findUnique: async () => ({ id: 2, teamId: "team-b", uniqueIdentifier: "B", ownerId: 1 }),
      findFirst: async () => ({ id: 2 }),
    },
    section: {
      findUnique: async (query) => {
        sectionQueries.push(query);
        return { id: 3, projectId: 2, section_title: "Todo" };
      },
    },
    member: { findMany: noRows },
    member_Team: { findMany: async () => [{ userId: 7 }] },
    page: { findMany: noRows },
    estimate: { updateMany: async (query) => estimateWrites.push(query) },
    priority: { updateMany: async (query) => priorityWrites.push(query) },
    savedContent: { updateMany: async (query) => savedContentWrites.push(query) },
    notification: { deleteMany: noCount },
    drafts: { deleteMany: noCount },
    reminder: { deleteMany: noCount },
    assignees: { findMany: noRows, deleteMany: noCount, updateMany: noCount },
    follower: { findMany: noRows, deleteMany: noCount },
    taskLabel: { findMany: noRows },
  };

  const mover = loadMover(prisma, {
    "@/utils/controllers/tasks/single": {
      TASK_IDENTITY_CONFLICT_CODE: "TASK_IDENTITY_CONFLICT",
      updateTaskSingle: async (data, _user, _agent, options) => {
        mutations.push(data);
        await options.onProjectChangedInTx(tx, { id: data.id, projectId: 1 }, { ...data, id: data.id });
        return { status: 200, json: { id: data.id, ...data } };
      },
    },
  });

  const result = await mover.moveTaskToDifferentBoard({
    taskId: 20,
    targetProjectId: 2,
    targetSectionId: 3,
    currentProjectId: 1,
    currentUser: { id: 7 },
  });

  assert.equal(result.success, true);
  assert.equal(rankingQueries.length >= 1, true);
  for (const query of rankingQueries) assert.deepEqual(query.select, { ranking: true });
  assert.equal(sectionQueries.length, 1);
  assert.deepEqual(mutations.map((mutation) => mutation.section), ["Todo", "Todo", "Todo"]);
  assert.equal(mutations.length, 3);

  const nestedLoads = taskQueries.filter((query) => query.include?.subTasks);
  assert.equal(nestedLoads.length, 2);
  for (const query of nestedLoads) assert.equal(query.relationLoadStrategy, "join");

  const joinedPageQueries = pageQueries.filter((query) => query.select?.links || query.select?.parentPage);
  assert.equal(joinedPageQueries.length >= 2, true);
  for (const query of joinedPageQueries) assert.equal(query.relationLoadStrategy, "join");

  for (const writes of [estimateWrites, priorityWrites, savedContentWrites]) {
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].where.taskId, { in: [20, 21, 22] });
  }
  assert.equal(estimateWrites[0].where.taskId.in.length, 3);
  assert.deepEqual(estimateWrites[0].data, { projectId: 2, sectionId: 3 });
  assert.deepEqual(priorityWrites[0].data, { projectId: 2, sectionId: 3 });
  assert.deepEqual(savedContentWrites[0].where, { taskId: { in: [20, 21, 22] }, projectId: 1 });
  assert.deepEqual(savedContentWrites[0].data, { projectId: 2 });
});
