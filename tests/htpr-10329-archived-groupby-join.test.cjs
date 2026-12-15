const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function archivedTasksModule(prisma) {
  return loadModule("src/utils/controllers/tasks/getArchivedTasks.ts", {
    "@prisma/client": { Prisma: {} },
    "@/lib/prisma": { default: prisma },
  });
}

function archivedByProjectModule(prisma, attachWaitingOnUsers) {
  return loadModule("src/utils/controllers/tasks/getArchivedTasksByProject.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/tasks/sameBoardRelations": {
      stripForeignTaskRelations: (task) => task,
    },
    "@/utils/controllers/projects/getAllIncludes": {
      getFullTaskInclude: () => ({}),
      getProjectWhere: (userId) => ({ ownerId: userId }),
      taskBoardOmit: {},
    },
    "./attachWaitingOnUsers": { attachWaitingOnUsers },
  });
}

test("tasksGetArchivedTasks loads relations with join and preserves filters, cursor, and response shape", async () => {
  const calls = [];
  const rows = [{ id: 11, title: "Archived ticket", status: "Archive", projectId: 7 }];
  const { default: tasksGetArchivedTasks } = archivedTasksModule({
    task: {
      findMany: async (args) => {
        calls.push(args);
        return rows;
      },
    },
  });

  const result = await tasksGetArchivedTasks(985, 42, 7, "all", "  bug  ");

  assert.deepEqual(result, { status: 200, json: rows });
  assert.equal(calls.length, 1);
  const args = calls[0];
  assert.equal(args.relationLoadStrategy, "join");
  assert.equal(args.take, 50);
  assert.deepEqual(args.cursor, { id: 42 });
  assert.equal(args.skip, 1);
  assert.deepEqual(args.where, {
    projectId: 7,
    title: { contains: "bug", mode: "insensitive" },
    project: {
      OR: [
        { ownerId: 985 },
        { members: { some: { userId: 985, agentId: null } } },
      ],
    },
    status: "Archive",
  });
  assert.deepEqual(args.orderBy, [
    { archivedAt: { sort: "desc", nulls: "last" } },
    { id: "desc" },
  ]);
  assert.equal(args.select.id, true);
  assert.equal(args.select.project.select.title, true);
});

test("tasksGetArchivedTasksMeta aggregates counts with groupBy and sorts by count desc then name asc", async () => {
  const calls = { groupBy: [], taskFindMany: 0, taskCount: 0, transaction: 0, projectFindMany: [] };
  const prisma = {
    task: {
      groupBy: async (args) => {
        calls.groupBy.push(args);
        return [
          { projectId: 10, _count: { _all: 3 } },
          { projectId: 20, _count: { _all: 3 } },
          { projectId: 30, _count: { _all: 1 } },
          { projectId: 40, _count: { _all: 2 } },
        ];
      },
      findMany: async () => {
        calls.taskFindMany += 1;
        return [];
      },
      count: async () => {
        calls.taskCount += 1;
        return 0;
      },
    },
    project: {
      findMany: async (args) => {
        calls.projectFindMany.push(args);
        return [
          { id: 10, name: "beta-name", title: "beta" },
          { id: 20, name: "alpha-name", title: "alpha" },
          { id: 40, name: "zeta-name", title: null },
        ];
      },
    },
    $transaction: async () => {
      calls.transaction += 1;
      return [];
    },
  };
  const { tasksGetArchivedTasksMeta } = archivedTasksModule(prisma);

  const result = await tasksGetArchivedTasksMeta(985, 7, "archive");

  assert.equal(result.status, 200);
  assert.equal(calls.transaction, 0);
  assert.equal(calls.taskFindMany, 0);
  assert.equal(calls.taskCount, 0);
  assert.equal(calls.groupBy.length, 1);
  assert.deepEqual(calls.groupBy[0], {
    by: ["projectId"],
    where: {
      projectId: 7,
      project: {
        status: "Archive",
        OR: [
          { ownerId: 985 },
          { members: { some: { userId: 985, agentId: null } } },
        ],
      },
      status: "Archive",
    },
    _count: { _all: true },
  });
  assert.equal(calls.projectFindMany.length, 1);
  assert.deepEqual(calls.projectFindMany[0], {
    where: { id: { in: [10, 20, 30, 40] } },
    select: { id: true, name: true, title: true },
  });
  assert.deepEqual(result.json, {
    total: 9,
    byProject: [
      { projectId: 20, name: "alpha", count: 3 },
      { projectId: 10, name: "beta", count: 3 },
      { projectId: 40, name: "zeta-name", count: 2 },
      { projectId: 30, name: "Project 30", count: 1 },
    ],
  });
});

test("tasksGetArchivedTasksMeta skips project lookup when groupBy returns no rows", async () => {
  let projectFindManyCalls = 0;
  const prisma = {
    task: {
      groupBy: async () => [],
    },
    project: {
      findMany: async () => {
        projectFindManyCalls += 1;
        return [];
      },
    },
  };
  const { tasksGetArchivedTasksMeta } = archivedTasksModule(prisma);

  const result = await tasksGetArchivedTasksMeta(985);

  assert.deepEqual(result, { status: 200, json: { total: 0, byProject: [] } });
  assert.equal(projectFindManyCalls, 0);
});

test("tasksGetArchivedTasksByProject loads relations with join and returns waiting-on users", async () => {
  const taskCalls = [];
  const prisma = {
    user: {
      findUnique: async (args) => (args.where.id === 985 ? { id: 985 } : null),
    },
    task: {
      findMany: async (args) => {
        taskCalls.push(args);
        return [
          { id: 5, title: "Archived", waitingOn: [{ taskId: 5, userId: 77 }] },
          { id: 6, title: "Other", waitingOn: [] },
        ];
      },
    },
  };
  const attachCalls = [];
  const { default: tasksGetArchivedTasksByProject } = archivedByProjectModule(
    prisma,
    async (tasks, userId) => {
      attachCalls.push({ tasks, userId });
      return tasks.map((task) => ({
        ...task,
        waitingOnUsers: task.waitingOn.map((entry) => ({
          id: entry.userId,
          name: `User ${entry.userId}`,
        })),
      }));
    },
  );

  const result = await tasksGetArchivedTasksByProject("15", "985");

  assert.equal(result.status, 200);
  assert.equal(taskCalls.length, 1);
  assert.equal(taskCalls[0].relationLoadStrategy, "join");
  assert.deepEqual(taskCalls[0].where, {
    projectId: 15,
    status: "Archive",
    project: { status: "Normal", ownerId: 985 },
  });
  assert.equal(attachCalls.length, 1);
  assert.equal(attachCalls[0].userId, 985);
  assert.deepEqual(result.json, [
    { id: 5, title: "Archived", waitingOn: [{ taskId: 5, userId: 77 }], waitingOnUsers: [{ id: 77, name: "User 77" }] },
    { id: 6, title: "Other", waitingOn: [], waitingOnUsers: [] },
  ]);
});
