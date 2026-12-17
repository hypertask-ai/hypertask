const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const doneColumns = loadModule("src/lib/doneColumns.ts");
const columnRole = loadModule("src/lib/mcp/boards/columnRole.ts");
const blockerStillOpen = loadModule("src/lib/mcp/tasks/blockerStillOpen.ts", {
  "@/lib/doneColumns": doneColumns,
  "@/lib/mcp/boards/columnRole": columnRole,
});
const blockingTasks = loadModule("src/lib/blockingTasks.ts", {
  "@/lib/mcp/tasks/blockerStillOpen": blockerStillOpen,
});

test("attachOpenBlockingTasks skips section reads for preloaded projects and queries missing ones", async () => {
  const sectionCalls = [];
  const loaderCalls = [];
  const prisma = {
    section: {
      findMany: async (args) => {
        sectionCalls.push(args);
        return [{ projectId: 22, section_title: "Done", isDone: true }];
      },
    },
  };
  const { attachOpenBlockingTasks } = loadModule(
    "src/utils/controllers/tasks/attachOpenBlockingTasks.ts",
    {
      "@/lib/prisma": { __esModule: true, default: prisma },
      "@/lib/doneColumns": doneColumns,
      "@/lib/blockingTasks": blockingTasks,
      "@/utils/controllers/notifications/inboxZero": {
        loadDoneTitlesByProject: async (projectIds, nameFallback, db) => {
          loaderCalls.push([...projectIds]);
          const rows = await db.section.findMany({
            where: { projectId: { in: [...projectIds] }, deleted: false },
            select: { projectId: true, section_title: true, isDone: true },
          });
          const byProject = new Map();
          for (const row of rows) {
            const list = byProject.get(row.projectId) ?? [];
            list.push(row);
            byProject.set(row.projectId, list);
          }
          return new Map(projectIds.map((projectId) => [
            projectId,
            new Set((byProject.get(projectId) ?? [])
              .filter((section) => section.isDone ?? nameFallback(section.section_title))
              .map((section) => section.section_title.trim().toLowerCase())),
          ]));
        },
      },
    },
  );
  const blocker = (id, projectId, section) => ({
    id,
    projectId,
    uniqueIndex: id,
    ticketNumber: `H-${id}`,
    title: `Task ${id}`,
    status: "Normal",
    section,
  });
  const result = await attachOpenBlockingTasks(
    [
      {
        id: 1,
        relatedFromTasks: [
          { targetTask: blocker(10, 15, "In Progress") },
          { targetTask: blocker(11, 22, "Done") },
        ],
      },
    ],
    new Map([[15, [{ section_title: "Done", isDone: true }]]]),
  );

  assert.deepEqual(loaderCalls, [[22]]);
  assert.equal(sectionCalls.length, 1);
  assert.deepEqual(sectionCalls[0].where.projectId.in, [22]);
  assert.deepEqual(result[0].blockingTasks.map((task) => task.id), [10]);
});

test("attachOpenBlockingTasks reads no sections when every blocker project is preloaded", async () => {
  let sectionReads = 0;
  let loaderCalls = 0;
  const prisma = {
    section: {
      findMany: async () => {
        sectionReads += 1;
        return [];
      },
    },
  };
  const { attachOpenBlockingTasks } = loadModule(
    "src/utils/controllers/tasks/attachOpenBlockingTasks.ts",
    {
      "@/lib/prisma": { __esModule: true, default: prisma },
      "@/lib/doneColumns": doneColumns,
      "@/lib/blockingTasks": blockingTasks,
      "@/utils/controllers/notifications/inboxZero": {
        loadDoneTitlesByProject: async () => {
          loaderCalls += 1;
          return new Map();
        },
      },
    },
  );
  const blocker = (id, projectId, section) => ({
    id,
    projectId,
    uniqueIndex: id,
    ticketNumber: `H-${id}`,
    title: `Task ${id}`,
    status: "Normal",
    section,
  });
  const result = await attachOpenBlockingTasks(
    [
      {
        id: 1,
        relatedFromTasks: [
          { targetTask: blocker(10, 15, "In Progress") },
          { targetTask: blocker(11, 22, "Done") },
        ],
      },
    ],
    new Map([
      [15, [{ section_title: "Done", isDone: true }]],
      [22, [{ section_title: "Done", isDone: true }]],
    ]),
  );

  assert.equal(loaderCalls, 0);
  assert.equal(sectionReads, 0);
  assert.deepEqual(result[0].blockingTasks.map((task) => task.id), [10]);
});

test("getBoardTasks starts subtasks and agent status reads without the parallel option", async () => {
  const calls = [];
  const project = {
    id: 15,
    section: [{ section_title: "Done", isDone: true }],
    project_view: { id: "project-view-15", allViews: [] },
  };
  const showsDeferred = Promise.withResolvers();
  const tasksDeferred = Promise.withResolvers();
  const blockersDeferred = Promise.withResolvers();
  const agentDeferred = Promise.withResolvers();
  const prisma = {
    project: { findFirst: async () => project },
    task: {
      findMany: async () => {
        calls.push(["tasks"]);
        return tasksDeferred.promise;
      },
    },
  };
  const getBoardTasks = loadModule(
    "src/utils/controllers/projects/getBoardTasks.ts",
    {
      "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (task) => task },
      "@/lib/prisma": { __esModule: true, default: prisma },
      "@/lib/ai/teamBillingSnapshotSelect": { teamBillingSnapshotSelect: {} },
      "@/utils/controllers/tasks/attachAgentStatus": {
        attachAgentStatus: (tasks) => {
          calls.push(["agent-status", tasks]);
          return agentDeferred.promise;
        },
      },
      "./getAllIncludes": {
        projectBootstrapSelect: {},
        taskBoardOmit: {},
        getBoardTaskInclude: () => ({}),
        getProjectIncludeWithoutTasks: () => ({}),
        getProjectViewInclude: () => ({ include: { default_view: true } }),
        getProjectWhere: () => ({ OR: [{ ownerId: 6 }] }),
        getTaskWhere: () => ({ status: "Normal" }),
      },
      "@/utils/helperFunctions/Views/BoardFilterSanitizer": {
        sanitizeProjectBoardFilters: (value) => value,
      },
      "@/lib/savedViews/boardDefaultSubtasks": {
        boardDefaultShowsSubtasks: () => {
          calls.push(["shows-subtasks"]);
          return showsDeferred.promise;
        },
      },
      "@/utils/controllers/tasks/attachWaitingOnUsers": {
        attachWaitingOnUsers: (tasks) => {
          calls.push(["waiting-on-users", tasks]);
          return Promise.resolve(tasks.map((task) => ({ ...task, waitingOnUser: null })));
        },
      },
      "@/utils/controllers/tasks/attachOpenBlockingTasks": {
        attachOpenBlockingTasks: (tasks, preloadedSectionsByProject) => {
          calls.push(["open-blockers", tasks, preloadedSectionsByProject]);
          return blockersDeferred.promise;
        },
      },
    },
  ).default;

  const pending = getBoardTasks(15, 6, 6);
  await tick();

  assert.deepEqual(calls.find(([name]) => name === "shows-subtasks"), ["shows-subtasks"]);
  assert.deepEqual(calls.find(([name]) => name === "tasks"), ["tasks"]);
  assert.equal(calls.some(([name]) => name === "agent-status"), false);
  assert.equal(calls.some(([name]) => name === "open-blockers"), false);

  tasksDeferred.resolve([{ id: 101 }]);
  await tick();

  assert.equal(calls.filter(([name]) => name === "agent-status").length, 1);
  assert.equal(calls.filter(([name]) => name === "waiting-on-users").length, 1);
  const blockersCall = calls.find(([name]) => name === "open-blockers");
  assert.equal(blockersCall.length, 3);
  assert.deepEqual(blockersCall[1], [{ id: 101 }]);
  assert.deepEqual(blockersCall[2].get(15), [{ section_title: "Done", isDone: true }]);

  blockersDeferred.resolve([{ id: 101, blockingTasks: [] }]);
  await tick();

  showsDeferred.resolve(false);
  agentDeferred.resolve([{ id: 101, agentStatus: null }]);
  const result = await pending;
  assert.equal(result.status, 200);
});
