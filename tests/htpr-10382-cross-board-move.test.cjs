const test = require("node:test"), assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs"), prismaClient = require("@prisma/client"), { stubFlags } = require("./helpers/flags.cjs");
const cycleFlag = { HTPR_10382_CYCLE_DELETE_GUARD_FLAG: "htpr-10382-cycle-delete-guard" };
const noop = async () => {};
function loadMover(prisma, extra = {}) {
  return load("src/utils/controllers/tasks/moveToDifferentBoard.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma }, "@prisma/client": prismaClient,
    "@/utils/generateRank": { __esModule: true, default: () => "rank" }, "./getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 1 },
    "@/pages/api/queues/duedateQueue": { cancelDueDateJob: noop, scheduleDueDateJob: noop }, "date-fns": { subMinutes: (date) => date },
    "@/utils/controllers/tasks/single": { TASK_IDENTITY_CONFLICT_CODE: "TASK_IDENTITY_CONFLICT", updateTaskSingle: async () => ({ status: 500, json: {} }) },
    "@/lib/api/errorMessage": { toErrorMessage: (_body, fallback) => fallback },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" }, "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/projects/archivedBoardTickets": { archivedBoardTicketRefusal: async () => null }, "../turbopuffer/turbopufferHelper": { upsertPageToTurbopuffer: noop }, ...extra,
  });
}
function cycleTx(tasks) {
  const parents = new Map(tasks.map((t) => [t.id, t.parentTaskId ?? null])), projects = new Map(tasks.map((t) => [t.id, t.projectId]));
  return { $queryRaw: async (strings, ...values) => {
    const sql = strings.join("?");
    if (sql.includes("WITH RECURSIVE")) {
      const [parentId, childId] = values, seen = new Set([parentId]);
      let current = parents.get(parentId) ?? null;
      while (current != null && !seen.has(current)) { seen.add(current); current = parents.get(current) ?? null; }
      return seen.has(childId) ? [{ id: childId }] : [];
    }
    assert.match(sql, /FOR SHARE/);
    return projects.get(values[0]) === values[1] ? [{ id: values[0] }] : [];
  } };
}
for (const [label, rows, cycles, valid] of [
  ["two-node cycle and self parent", [{ id: 1, projectId: 10, parentTaskId: 2 }, { id: 2, projectId: 10, parentTaskId: 1 }], [[2, 10, 1], [1, 10, 1]], []],
  ["three-node cycle", [{ id: 1, projectId: 10, parentTaskId: null }, { id: 2, projectId: 10, parentTaskId: 1 }, { id: 3, projectId: 10, parentTaskId: 2 }, { id: 4, projectId: 10, parentTaskId: null }], [[3, 10, 1]], [[1, 4], [2, 3]]],
]) {
  test(`parentTaskId rejects a ${label} and allows valid parents`, async () => {
    const access = load("src/utils/controllers/tasks/parentTaskAccess.ts", {
      "@/lib/flags": { FEATURE_FLAG_OWNER_USER_ID: 6, ...stubFlags({ "htpr-10382-cycle-delete-guard": true }) },
      "@/lib/flags/definitions/htpr-10382-cycle-delete-guard": cycleFlag,
    }), tx = cycleTx(rows);
    for (const [parentId, projectId, childId] of cycles) {
      await assert.rejects(access.assertParentTaskOnBoard(tx, parentId, projectId, childId), (error) => error instanceof access.ParentTaskCycleError);
    }
    for (const [parentId, childId] of valid) await access.assertParentTaskOnBoard(tx, parentId, 10, childId);
  });
}
test("nested task loading and subtask deletion stop on a parent cycle", async () => {
  const tasks = new Map([[1, { id: 1, subTasks: [{ id: 2 }] }], [2, { id: 2, subTasks: [{ id: 3 }] }], [3, { id: 3, subTasks: [{ id: 1 }] }]]);
  const mover = loadMover({ task: { findUnique: async ({ where }) => {
    const task = tasks.get(where.id);
    return task ? { ...task, subTasks: task.subTasks.map((subTask) => ({ ...tasks.get(subTask.id) })) } : null;
  } } });
  const loaded = await mover.getTaskWithNestedSubtasks(1);
  assert.equal(loaded.id, 1); assert.equal(loaded.subTasks[0].id, 2);
  assert.equal(loaded.subTasks[0].subTasks[0].id, 3); assert.deepEqual(loaded.subTasks[0].subTasks[0].subTasks, []);
  const deleted = [], tx = { $queryRaw: async () => [], page: { findMany: async () => [], update: noop }, task: { deleteMany: async ({ where }) => (deleted.push(where.id), { count: 1 }) } };
  const empty = { findMany: async () => [], deleteMany: async () => ({ count: 0 }), updateMany: async () => ({ count: 0 }), update: async () => ({}), delete: async () => ({}), create: async () => ({}) };
  const deletionPrisma = new Proxy({
    task: { findUnique: async ({ where }) => { const task = tasks.get(where.id); return task ? { subTasks: task.subTasks } : null; }, deleteMany: tx.task.deleteMany },
    $transaction: async (callback) => callback(tx),
  }, { get: (target, property) => property in target ? target[property] : empty });
  const deletion = load("src/utils/controllers/tasks/invokeTaskDelete.ts", {
    "@/lib/prisma": { __esModule: true, default: deletionPrisma }, "@/lib/db/softDeleteReads": { anyStatus: {} },
    "@/lib/mcp/tasks/agentMutationFence": { assertAgentAssignmentChangeAllowed: noop, cancelAgentMutationLeaseForHumanOverride: noop },
    "@prisma/client": prismaClient, "@/lib/flags": { HTPR_10124_ATOMIC_TASK_CLEANUP_FLAG: "x", ...stubFlags({ "htpr-10382-cycle-delete-guard": true }) },
    "@/lib/flags/definitions/htpr-10382-cycle-delete-guard": cycleFlag,
    "@/utils/controllers/notifications/broadcastInboxForTask": { broadcastInboxForTask: noop },
    "../turbopuffer/turbopufferHelper": { deleteManyCommentsInTurbopuffer: noop, deleteTaskInTurbopuffer: () => {} },
  });
  const claim = { taskIds: [1, 2, 3], claimedAt: new Date(), ownerUserId: 7 };
  assert.equal(await deletion.deleteSubTasks(1, claim, new Set([1])), "success");
  assert.deepEqual(deleted.sort(), [2, 3]);
});
test("updateDueDateQueue schedules the moved task on the destination board", async () => {
  const cancelled = [], scheduled = [];
  const mover = loadMover({}, { "@/pages/api/queues/duedateQueue": {
    cancelDueDateJob: async (taskId, projectId) => cancelled.push([taskId, projectId]),
    scheduleDueDateJob: async (payload) => scheduled.push(payload),
  } });
  const dueDate = new Date(Date.now() + 60 * 60 * 1000);
  await mover.updateDueDateQueue({ id: 7, projectId: 10, dueDate }, 10, 20);
  assert.deepEqual(cancelled, [[7, 10]]); assert.deepEqual(scheduled, [{ taskId: 7, projectId: 20 }]);
});
test("moving strips non-member humans and agents and clears non-member waitingOn fields", async () => {
  const memberQueries = [], deletedAssignees = [], deletedFollowers = [], assigneeUpdates = [], taskUpdates = [], prisma = {
    project: { findUnique: async () => ({ ownerId: 1 }) },
    member: { findMany: async ({ where }) => { memberQueries.push(where); return where.agentId === null ? [{ userId: 2 }] : [{ agentId: "agent-member" }]; } },
    task: { findUnique: async () => ({ waitingOnUserId: 9, waitingOnAgentId: "agent-outsider" }), update: async (query) => (taskUpdates.push(query), query) },
    assignees: {
      findMany: async () => [{ id: 1, userId: 2, agentId: null }, { id: 2, userId: 9, agentId: null }, { id: 3, userId: 1, agentId: "agent-member" }, { id: 4, userId: 1, agentId: "agent-outsider" }],
      deleteMany: async ({ where }) => deletedAssignees.push(...where.id.in), updateMany: async (query) => assigneeUpdates.push(query),
    },
    follower: {
      findMany: async () => [{ id: "f1", userId: 2, agentId: null }, { id: "f2", userId: 9, agentId: null }, { id: "f3", userId: 1, agentId: "agent-member" }, { id: "f4", userId: 1, agentId: "agent-outsider" }],
      deleteMany: async ({ where }) => deletedFollowers.push(...where.id.in),
    },
  };
  const mover = loadMover(prisma);
  await mover.unAssignMembersNotInNewBoard(7, 20);
  assert.equal(memberQueries.length, 2);
  assert.deepEqual(memberQueries[0], { projectId: 20, status: "Accepted", agentId: null });
  assert.deepEqual(memberQueries[1], { projectId: 20, status: "Accepted", agentId: { not: null }, agent: { revokedAt: null } });
  assert.deepEqual(deletedAssignees.sort(), [2, 4]); assert.deepEqual(deletedFollowers.sort(), ["f2", "f4"]);
  assert.deepEqual(assigneeUpdates, [{ where: { taskId: 7 }, data: { snoozeUntil: null } }]);
  assert.deepEqual(taskUpdates, [{ where: { id: 7 }, data: { waitingOnUserId: null, waitingOnAgentId: null } }]);
  const kept = [];
  prisma.task.findUnique = async () => ({ waitingOnUserId: 2, waitingOnAgentId: "agent-member" });
  prisma.task.update = async (query) => kept.push(query);
  await mover.unAssignMembersNotInNewBoard(7, 20);
  assert.deepEqual(kept, []);
});
test("duplicateTags creates one destination label per value across the moved tree", async () => {
  const labels = [], taskLabelCreates = [], taskLabelDeletes = []; let labelId = 100;
  const taskLabels = new Map([[1, [{ id: 11, label: { value: "bug" } }, { id: 12, label: { value: "ui" } }]], [2, [{ id: 21, label: { value: "bug" } }]], [3, [{ id: 31, label: { value: "ui" } }, { id: 32, label: { value: "bug" } }]]]), prisma = {
    project: { findUnique: async () => ({ ownerId: 1 }) }, member: { findMany: async () => [] }, task: { findUnique: async () => null },
    assignees: { findMany: async () => [] }, follower: { findMany: async () => [] },
    notification: { deleteMany: async () => ({ count: 0 }) }, drafts: { deleteMany: async () => ({ count: 0 }) }, reminder: { deleteMany: async () => ({ count: 0 }) },
    taskLabel: { findMany: async ({ where }) => taskLabels.get(where.taskId) ?? [], delete: async ({ where }) => taskLabelDeletes.push(where.id), create: async ({ data }) => taskLabelCreates.push(data) },
    label: { findFirst: async () => null, create: async ({ data }) => { labels.push(data); return { id: labelId++, value: data.value, projectId: data.projectId }; } },
  };
  const mover = loadMover(prisma);
  await mover.cleanupTaskAndNestedSubtasks({ id: 1, subTasks: [{ id: 2, subTasks: [{ id: 3, subTasks: [] }] }] }, 20);
  assert.deepEqual(labels.map((label) => label.value), ["bug", "ui"]);
  assert.ok(labels.every((label) => label.projectId === 20));
  assert.equal(taskLabelDeletes.length, 5); assert.equal(taskLabelCreates.length, 3);
  assert.deepEqual(taskLabelCreates, [{ taskId: 2, labelId: 100 }, { taskId: 3, labelId: 101 }, { taskId: 3, labelId: 100 }]);
});
