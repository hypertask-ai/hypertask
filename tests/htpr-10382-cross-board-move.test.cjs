const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

function loadMover(prisma, extra = {}) {
  return load("src/utils/controllers/tasks/moveToDifferentBoard.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@prisma/client": require("@prisma/client"),
    "@/utils/generateRank": { __esModule: true, default: () => "rank" },
    "./getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 1 },
    "@/pages/api/queues/duedateQueue": {
      cancelDueDateJob: async () => {},
      scheduleDueDateJob: async () => {},
    },
    "date-fns": { subMinutes: (date) => date },
    "@/utils/controllers/tasks/single": {
      TASK_IDENTITY_CONFLICT_CODE: "TASK_IDENTITY_CONFLICT",
      updateTaskSingle: async () => ({ status: 500, json: {} }),
    },
    "@/lib/api/errorMessage": { toErrorMessage: (_body, fallback) => fallback },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/projects/archivedBoardTickets": { archivedBoardTicketRefusal: async () => null },
    "../turbopuffer/turbopufferHelper": { upsertPageToTurbopuffer: async () => {} },
    ...extra,
  });
}

function parentCycleHarness(tasks) {
  const parents = new Map(tasks.map((task) => [task.id, task.parentTaskId ?? null]));
  const projectById = new Map(tasks.map((task) => [task.id, task.projectId]));
  return {
    $queryRaw: async (strings, ...values) => {
      const sql = strings.join("?");
      if (sql.includes("WITH RECURSIVE")) {
        const [parentId, childId] = values;
        const seen = new Set([parentId]);
        let current = parents.get(parentId) ?? null;
        while (current != null && !seen.has(current)) {
          seen.add(current);
          current = parents.get(current) ?? null;
        }
        return seen.has(childId) ? [{ id: childId }] : [];
      }
      assert.match(sql, /FOR SHARE/);
      const [id, projectId] = values;
      return projectById.get(id) === projectId ? [{ id }] : [];
    },
  };
}

test("parentTaskId rejects a two-node cycle and a self parent", async () => {
  const access = load("src/utils/controllers/tasks/parentTaskAccess.ts", {});
  const tx = parentCycleHarness([
    { id: 1, projectId: 10, parentTaskId: 2 },
    { id: 2, projectId: 10, parentTaskId: 1 },
  ]);
  await assert.rejects(
    access.assertParentTaskOnBoard(tx, 2, 10, 1),
    (error) => error instanceof access.ParentTaskCycleError,
  );
  await assert.rejects(
    access.assertParentTaskOnBoard(tx, 1, 10, 1),
    (error) => error instanceof access.ParentTaskCycleError,
  );
});

test("parentTaskId rejects a three-node cycle and still allows a non-cycle parent", async () => {
  const access = load("src/utils/controllers/tasks/parentTaskAccess.ts", {});
  const tx = parentCycleHarness([
    { id: 1, projectId: 10, parentTaskId: null },
    { id: 2, projectId: 10, parentTaskId: 1 },
    { id: 3, projectId: 10, parentTaskId: 2 },
    { id: 4, projectId: 10, parentTaskId: null },
  ]);
  await assert.rejects(
    access.assertParentTaskOnBoard(tx, 3, 10, 1),
    (error) => error instanceof access.ParentTaskCycleError,
  );
  await access.assertParentTaskOnBoard(tx, 1, 10, 4);
  await access.assertParentTaskOnBoard(tx, 2, 10, 3);
});

test("nested task loading and subtask deletion stop on a parent cycle", async () => {
  const tasks = new Map([
    [1, { id: 1, subTasks: [{ id: 2 }] }],
    [2, { id: 2, subTasks: [{ id: 3 }] }],
    [3, { id: 3, subTasks: [{ id: 1 }] }],
  ]);
  const prisma = {
    task: {
      findUnique: async ({ where }) => {
        const task = tasks.get(where.id);
        return task ? { ...task, subTasks: task.subTasks.map((subTask) => ({ ...tasks.get(subTask.id) })) } : null;
      },
    },
  };
  const mover = loadMover(prisma);
  const loaded = await mover.getTaskWithNestedSubtasks(1);
  assert.equal(loaded.id, 1);
  assert.equal(loaded.subTasks[0].id, 2);
  assert.equal(loaded.subTasks[0].subTasks[0].id, 3);
  assert.deepEqual(loaded.subTasks[0].subTasks[0].subTasks, []);

  const deleted = [];
  const tx = {
    $queryRaw: async () => [],
    page: { findMany: async () => [], update: async () => ({}) },
    task: {
      deleteMany: async ({ where }) => {
        deleted.push(where.id);
        return { count: 1 };
      },
    },
  };
  const emptyModel = {
    findMany: async () => [],
    deleteMany: async () => ({ count: 0 }),
    updateMany: async () => ({ count: 0 }),
    update: async () => ({}),
    delete: async () => ({}),
    create: async () => ({}),
  };
  const deletionPrisma = new Proxy({
    task: {
      findUnique: async ({ where }) => {
        const task = tasks.get(where.id);
        return task ? { subTasks: task.subTasks } : null;
      },
      deleteMany: tx.task.deleteMany,
    },
    $transaction: async (callback) => callback(tx),
  }, {
    get: (target, property) => property in target ? target[property] : emptyModel,
  });
  const deletion = load("src/utils/controllers/tasks/invokeTaskDelete.ts", {
    "@/lib/prisma": { __esModule: true, default: deletionPrisma },
    "@/lib/db/softDeleteReads": { anyStatus: {} },
    "@/lib/mcp/tasks/agentMutationFence": {
      assertAgentAssignmentChangeAllowed: async () => {},
      cancelAgentMutationLeaseForHumanOverride: async () => {},
    },
    "@prisma/client": require("@prisma/client"),
    "@/lib/flags": { HTPR_10124_ATOMIC_TASK_CLEANUP_FLAG: "x", isFeatureEnabled: async () => false },
    "@/utils/controllers/notifications/broadcastInboxForTask": { broadcastInboxForTask: async () => {} },
    "../turbopuffer/turbopufferHelper": { deleteManyCommentsInTurbopuffer: async () => {}, deleteTaskInTurbopuffer: () => {} },
  });
  const claim = { taskIds: [1, 2, 3], claimedAt: new Date(), ownerUserId: 7 };
  assert.equal(await deletion.deleteSubTasks(1, claim, new Set([1])), "success");
  assert.deepEqual(deleted.sort(), [2, 3]);
});

test("updateDueDateQueue schedules the moved task on the destination board", async () => {
  const cancelled = [];
  const scheduled = [];
  const mover = loadMover({}, {
    "@/pages/api/queues/duedateQueue": {
      cancelDueDateJob: async (taskId, projectId) => cancelled.push([taskId, projectId]),
      scheduleDueDateJob: async (payload) => scheduled.push(payload),
    },
  });
  const dueDate = new Date(Date.now() + 60 * 60 * 1000);
  await mover.updateDueDateQueue({ id: 7, projectId: 10, dueDate }, 10, 20);
  assert.deepEqual(cancelled, [[7, 10]]);
  assert.deepEqual(scheduled, [{ taskId: 7, projectId: 20 }]);
});

test("moving strips non-member humans and agents and clears non-member waitingOn fields", async () => {
  const memberQueries = [];
  const deletedAssignees = [];
  const deletedFollowers = [];
  const assigneeUpdates = [];
  const taskUpdates = [];
  const prisma = {
    project: { findUnique: async () => ({ ownerId: 1 }) },
    member: {
      findMany: async ({ where }) => {
        memberQueries.push(where);
        if (where.agentId === null) return [{ userId: 2 }];
        return [{ agentId: "agent-member" }];
      },
    },
    task: {
      findUnique: async () => ({ waitingOnUserId: 9, waitingOnAgentId: "agent-outsider" }),
      update: async (query) => {
        taskUpdates.push(query);
        return query;
      },
    },
    assignees: {
      findMany: async () => [
        { id: 1, userId: 2, agentId: null },
        { id: 2, userId: 9, agentId: null },
        { id: 3, userId: 1, agentId: "agent-member" },
        { id: 4, userId: 1, agentId: "agent-outsider" },
      ],
      deleteMany: async ({ where }) => deletedAssignees.push(...where.id.in),
      updateMany: async (query) => assigneeUpdates.push(query),
    },
    follower: {
      findMany: async () => [
        { id: "f1", userId: 2, agentId: null },
        { id: "f2", userId: 9, agentId: null },
        { id: "f3", userId: 1, agentId: "agent-member" },
        { id: "f4", userId: 1, agentId: "agent-outsider" },
      ],
      deleteMany: async ({ where }) => deletedFollowers.push(...where.id.in),
    },
  };
  const mover = loadMover(prisma);
  await mover.unAssignMembersNotInNewBoard(7, 20);
  assert.equal(memberQueries.length, 2);
  assert.deepEqual(memberQueries[0], { projectId: 20, status: "Accepted", agentId: null });
  assert.deepEqual(memberQueries[1], {
    projectId: 20,
    status: "Accepted",
    agentId: { not: null },
    agent: { revokedAt: null },
  });
  assert.deepEqual(deletedAssignees.sort(), [2, 4]);
  assert.deepEqual(deletedFollowers.sort(), ["f2", "f4"]);
  assert.deepEqual(assigneeUpdates, [{ where: { taskId: 7 }, data: { snoozeUntil: null } }]);
  assert.deepEqual(taskUpdates, [{
    where: { id: 7 },
    data: { waitingOnUserId: null, waitingOnAgentId: null },
  }]);

  const kept = [];
  prisma.task.findUnique = async () => ({ waitingOnUserId: 2, waitingOnAgentId: "agent-member" });
  prisma.task.update = async (query) => kept.push(query);
  await mover.unAssignMembersNotInNewBoard(7, 20);
  assert.deepEqual(kept, []);
});

test("duplicateTags creates one destination label per value across the moved tree", async () => {
  const labels = [];
  const taskLabelCreates = [];
  const taskLabelDeletes = [];
  let labelId = 100;
  const taskLabels = new Map([
    [1, [{ id: 11, label: { value: "bug" } }, { id: 12, label: { value: "ui" } }]],
    [2, [{ id: 21, label: { value: "bug" } }]],
    [3, [{ id: 31, label: { value: "ui" } }, { id: 32, label: { value: "bug" } }]],
  ]);
  const prisma = {
    project: { findUnique: async () => ({ ownerId: 1 }) },
    member: { findMany: async () => [] },
    task: { findUnique: async () => null },
    assignees: { findMany: async () => [] },
    follower: { findMany: async () => [] },
    notification: { deleteMany: async () => ({ count: 0 }) },
    drafts: { deleteMany: async () => ({ count: 0 }) },
    reminder: { deleteMany: async () => ({ count: 0 }) },
    taskLabel: {
      findMany: async ({ where }) => taskLabels.get(where.taskId) ?? [],
      delete: async ({ where }) => taskLabelDeletes.push(where.id),
      create: async ({ data }) => taskLabelCreates.push(data),
    },
    label: {
      findFirst: async () => null,
      create: async ({ data }) => {
        const created = { id: labelId++, value: data.value, projectId: data.projectId };
        labels.push(data);
        return created;
      },
    },
  };
  const mover = loadMover(prisma);
  await mover.cleanupTaskAndNestedSubtasks({
    id: 1,
    subTasks: [{ id: 2, subTasks: [{ id: 3, subTasks: [] }] }],
  }, 20);
  assert.deepEqual(labels.map((label) => label.value), ["bug", "ui"]);
  assert.ok(labels.every((label) => label.projectId === 20));
  assert.equal(taskLabelDeletes.length, 5);
  assert.equal(taskLabelCreates.length, 3);
  assert.deepEqual(taskLabelCreates, [
    { taskId: 2, labelId: 100 },
    { taskId: 3, labelId: 101 },
    { taskId: 3, labelId: 100 },
  ]);
});
