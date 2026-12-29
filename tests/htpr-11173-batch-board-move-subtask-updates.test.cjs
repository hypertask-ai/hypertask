const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const prismaClient = require("@prisma/client");

const noop = async () => {};
const noCount = async () => ({ count: 0 });
const noRows = async () => [];

function moveHarness({ members, sourceTeam = "team-a" }) {
  const calls = { teamReads: [], ownerWrites: [], estimate: [], priority: [], savedContent: [], boardMembers: [], removedAssignees: [] };
  const task = (id, userId, parentTaskId, subTasks = []) => ({ id, userId, parentTaskId, projectId: 1, status: "Normal", subTasks });
  const grandchild = task(22, 9, 21);
  const child = task(21, 8, 20, [grandchild]);
  const sibling = task(23, 7, 20);
  const tasks = new Map([task(20, 7, null, [child, sibling]), child, grandchild, sibling].map((row) => [row.id, row]));
  const record = (list) => async (query) => { list.push(query); return { count: 0 }; };
  const page = { findMany: noRows, updateMany: noCount };
  const prisma = {
    $transaction: async (run) => run({ page, $queryRaw: noRows }),
    task: {
      findUnique: async ({ where, select }) => (select ? null : { ...tasks.get(where.id) }),
      findFirst: async () => null,
      updateMany: async (query) => {
        calls.ownerWrites.push(query);
        for (const id of query.where.id.in) tasks.get(id).userId = query.data.userId;
      },
    },
    project: {
      findUnique: async ({ where }) => (where.id === 2
        ? { id: 2, teamId: "team-b", uniqueIdentifier: "B", ownerId: 7 }
        : { id: 1, teamId: sourceTeam }),
      findFirst: async () => ({ id: 2 }),
    },
    section: { findUnique: async () => ({ id: 3, projectId: 2, section_title: "Todo" }) },
    member: { findMany: async (query) => { calls.boardMembers.push(query); return []; } },
    member_Team: {
      findMany: async (query) => {
        calls.teamReads.push(query);
        return members.filter((userId) => query.where.userId.in.includes(userId)).map((userId) => ({ userId }));
      },
    },
    estimate: { updateMany: record(calls.estimate) },
    priority: { updateMany: record(calls.priority) },
    savedContent: { updateMany: record(calls.savedContent) },
    notification: { deleteMany: noCount },
    drafts: { deleteMany: noCount },
    reminder: { deleteMany: noCount },
    assignees: {
      findMany: async ({ where }) => [{ id: where.taskId * 10, userId: 7 }, { id: where.taskId * 10 + 1, userId: 8 }],
      deleteMany: async ({ where }) => calls.removedAssignees.push(...where.id.in),
      updateMany: noCount,
    },
    follower: { findMany: noRows, deleteMany: noCount },
    taskLabel: { findMany: noRows },
  };
  const { moveTaskToDifferentBoard } = load("src/utils/controllers/tasks/moveToDifferentBoard.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@prisma/client": prismaClient,
    "@/utils/generateRank": { __esModule: true, default: () => "rank" },
    "./getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 1 },
    "@/utils/controllers/tasks/duedateQueue": { cancelDueDateJob: noop, scheduleDueDateJob: noop },
    "date-fns": { subMinutes: (date) => date },
    "@/utils/controllers/tasks/single": {
      TASK_IDENTITY_CONFLICT_CODE: "TASK_IDENTITY_CONFLICT",
      updateTaskSingle: async (data) => ({ status: 200, json: data }),
    },
    "@/lib/api/errorMessage": { toErrorMessage: (_body, fallback) => fallback },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/projects/archivedBoardTickets": { archivedBoardTicketRefusal: async () => null },
    "../turbopuffer/turbopufferHelper": { upsertPageToTurbopuffer: noop },
  });
  const move = () => moveTaskToDifferentBoard({
    taskId: 20, targetProjectId: 2, targetSectionId: 3, currentProjectId: 1, currentUser: { id: 5 },
  });
  const owners = () => Object.fromEntries([...tasks].map(([id, row]) => [id, row.userId]));
  return { calls, move, owners };
}

test("a team switch reassigns only tasks owned outside the new team, with one read and one write", async () => {
  const { calls, move, owners } = moveHarness({ members: [7] });
  assert.equal((await move()).success, true);
  assert.deepEqual(owners(), { 20: 7, 21: 5, 22: 5, 23: 7 });
  assert.equal(calls.teamReads.length, 1);
  assert.equal(calls.teamReads[0].where.teamId, "team-b");
  assert.deepEqual(calls.teamReads[0].where.userId.in, [7, 8, 9]);
  assert.equal(calls.ownerWrites.length, 1);
});

test("a team switch writes no owners when every owner belongs to the new team", async () => {
  const { calls, move, owners } = moveHarness({ members: [7, 8, 9] });
  assert.equal((await move()).success, true);
  assert.deepEqual(owners(), { 20: 7, 21: 8, 22: 9, 23: 7 });
  assert.equal(calls.ownerWrites.length, 0);
});

test("a move within one team leaves owners alone and skips the team lookup", async () => {
  const { calls, move, owners } = moveHarness({ members: [], sourceTeam: "team-b" });
  assert.equal((await move()).success, true);
  assert.deepEqual(owners(), { 20: 7, 21: 8, 22: 9, 23: 7 });
  assert.equal(calls.teamReads.length, 0);
});

test("related rows update once for the whole tree and board membership loads once", async () => {
  const { calls, move } = moveHarness({ members: [7] });
  await move();
  const taskId = { in: [20, 21, 22, 23] };
  const data = { projectId: 2, sectionId: 3 };
  assert.deepEqual(calls.estimate, [{ where: { taskId }, data }]);
  assert.deepEqual(calls.priority, [{ where: { taskId }, data }]);
  assert.deepEqual(calls.savedContent, [{ where: { taskId, projectId: 1 }, data: { projectId: 2 } }]);
  assert.equal(calls.boardMembers.length, 2);
  assert.deepEqual(calls.removedAssignees.sort(), [201, 211, 221, 231]);
});

test("board member lookup returns owner and member ids from one joined read, and reports a missing board", async () => {
  const reads = [];
  const { default: getMemberAndOwner } = load("src/utils/controllers/getMemberAndOwnerForBoard.ts", {
    "@/lib/prisma": { default: { project: { findUnique: async (query) => {
      reads.push(query);
      return query.where.id === 2 ? { ownerId: 7, members: [{ userId: 8 }, { userId: 9 }] } : null;
    } } } },
  });
  assert.deepEqual(await getMemberAndOwner(2), [7, 8, 9]);
  assert.deepEqual(reads, [{
    where: { id: 2 },
    relationLoadStrategy: "join",
    select: { ownerId: true, members: { where: { agentId: null }, select: { userId: true } } },
  }]);
  assert.equal(await getMemberAndOwner(404), "something went wrong");
});
