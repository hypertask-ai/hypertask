const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadController(prisma, calls, overrides = {}) {
  const stubs = {
    "@/lib/tasks/sameBoardRelations": require("./task-route-loader.cjs").load("src/lib/tasks/sameBoardRelations.ts", {}),
    "@/lib/flags": { isFeatureEnabled: () => assert.fail("board status must not read a feature flag") },
    "@/utils/controllers/tasks/attachAgentStatus": {
      attachAgentStatus: async (tasks) => {
        calls.push(["agent-status", tasks]);
        return tasks.map((task) => ({ ...task, agentStatus: { agentName: "RUNNER 11", at: "2026-10-29T06:00:00.000Z" } }));
      },
    },
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/ai/teamBillingSnapshotSelect": { teamBillingSnapshotSelect: {} },
    "./getAllIncludes": {
      getBoardTaskInclude: (options) => {
        calls.push(["board-task-include", options]);
        return { notifications: { where: { userId: options.userDbId } } };
      },
      getProjectIncludeWithoutTasks: (options) => {
        calls.push(["project-include", options]);
        return { sections: true };
      },
      getProjectViewInclude: (options) => {
        calls.push(["view-include", options]);
        return { include: { default_view: true } };
      },
      getProjectWhere: (userId) => {
        calls.push(["project-where", userId]);
        return { OR: [{ ownerId: userId }] };
      },
      getTaskWhere: () => ({ status: "Normal" }),
      taskBoardOmit: { description: true },
    },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {
      sanitizeProjectBoardFilters: (project) => ({
        ...project,
        sanitized: true,
      }),
    },
    "@/lib/savedViews/boardDefaultSubtasks": { boardDefaultShowsSubtasks: async () => false },
    "@/utils/controllers/tasks/attachWaitingOnUsers": {
      attachWaitingOnUsers: async (tasks) => {
        calls.push(["waiting-on-users", tasks]);
        return tasks.map((task) => ({ ...task, waitingOnUser: null }));
      },
    },
    "@/utils/controllers/tasks/attachOpenBlockingTasks": {
      attachOpenBlockingTasks: async (tasks) => {
        calls.push(["open-blockers", tasks]);
        return tasks.map((task) => ({ ...task, blockingTasks: [] }));
      },
    },
    ...overrides,
  };
  return loadModule("src/utils/controllers/projects/getBoardTasks.ts", stubs, { cache: new Map() }).default;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("board payload checks access before querying task content", async () => {
  const calls = [];
  const project = {
    id: 15,
    project_view: {
      id: "project-view-15",
      default_view: { id: "default-view" },
      allViews: ["my-view"],
    },
  };
  const prisma = {
    project: {
      findFirst: async (args) => {
        calls.push(["project", args]);
        return project;
      },
    },
    task: {
      findMany: async (args) => {
        calls.push(["tasks", args]);
        return [{ id: 101 }];
      },
    },
  };
  const getBoardTasks = loadController(prisma, calls);

  const result = await getBoardTasks("15", "6", 6);

  assert.deepEqual(
    calls.filter(([name]) => name === "project" || name === "tasks").map(([name]) => name),
    ["project", "tasks"],
  );
  assert.deepEqual(calls.find(([name]) => name === "project")[1].where, {
    id: 15,
    status: "Normal",
    OR: [{ ownerId: 6 }],
  });
  assert.deepEqual(calls.find(([name]) => name === "board-task-include")[1], {
    userId: 6,
    userDbId: 6,
    currentUserId: 6,
    includeCachedDescription: true,
  });
  assert.deepEqual(calls.find(([name]) => name === "open-blockers")[1], [
    { id: 101 },
  ]);
  assert.deepEqual(calls.find(([name]) => name === "waiting-on-users")[1], [
    { id: 101, blockingTasks: [] },
  ]);
  assert.deepEqual(result, {
    status: 200,
    json: {
      project: {
        id: 15,
        project_view: {
          id: "project-view-15",
          default_view: { id: "default-view" },
        },
        sanitized: true,
      },
      tasks: [{ id: 101, blockingTasks: [], waitingOnUser: null, agentStatus: { agentName: "RUNNER 11", at: "2026-10-29T06:00:00.000Z" } }],
      allViews: ["my-view"],
    },
  });
  assert.deepEqual(
    calls.find(([name]) => name === "project")[1].select.project_view,
    { include: { default_view: true } },
  );
  assert.deepEqual(project.project_view.allViews, ["my-view"]);
});

test("denied board access never queries task content", async () => {
  const calls = [];
  const prisma = {
    project: {
      findFirst: async () => {
        calls.push(["project"]);
        return null;
      },
    },
    task: {
      findMany: async () => {
        calls.push(["tasks"]);
        return [];
      },
    },
  };
  const getBoardTasks = loadController(prisma, calls);

  const result = await getBoardTasks(15, 6, 6);

  assert.deepEqual(result, {
    status: 403,
    json: { message: "No access to this board" },
  });
  assert.equal(calls.some(([name]) => name === "tasks" || name === "agent-status"), false);
});

test("invalid identifiers stop before any database query", async () => {
  const calls = [];
  const prisma = {
    project: {
      findFirst: async () => {
        calls.push(["project"]);
        return null;
      },
    },
    task: {
      findMany: async () => {
        calls.push(["tasks"]);
        return [];
      },
    },
  };
  const getBoardTasks = loadController(prisma, calls);

  const result = await getBoardTasks("not-a-project", 6, 6);

  assert.deepEqual(result, {
    status: 400,
    json: { message: "projectId and userId are required" },
  });
  assert.deepEqual(calls, []);
});

test("board loading uses joined relation loading for project and tasks", async () => {
  const calls = [];
  const prisma = {
    project: {
      findFirst: async (args) => {
        calls.push(["project", args]);
        return { id: 7049, project_view: { id: "project-view", allViews: [] } };
      },
    },
    task: {
      findMany: async (args) => {
        calls.push(["tasks", args]);
        return [{ id: 101 }];
      },
    },
  };
  const getBoardTasks = loadController(prisma, calls);

  const result = await getBoardTasks("7049", "985", 985);

  assert.equal(result.status, 200);
  assert.equal(calls.find(([name]) => name === "project")[1].relationLoadStrategy, "join");
  assert.equal(calls.find(([name]) => name === "tasks")[1].relationLoadStrategy, "join");
});

test("default board loading overlaps subtasks and agent status reads with task reads", async () => {
  const calls = [];
  const project = {
    id: 15,
    project_view: {
      id: "project-view-15",
      default_view: { id: "default-view" },
      allViews: ["my-view"],
    },
  };
  const showsDeferred = Promise.withResolvers();
  const tasksDeferred = Promise.withResolvers();
  const agentDeferred = Promise.withResolvers();
  const blockersDeferred = Promise.withResolvers();
  const prisma = {
    project: {
      findFirst: async (args) => {
        calls.push(["project", args]);
        return project;
      },
    },
    task: {
      findMany: async (args) => {
        calls.push(["tasks", args]);
        return tasksDeferred.promise;
      },
    },
  };
  const getBoardTasks = loadController(prisma, calls, {
    "@/lib/savedViews/boardDefaultSubtasks": {
      boardDefaultShowsSubtasks: () => {
        calls.push(["shows-subtasks"]);
        return showsDeferred.promise;
      },
    },
    "@/utils/controllers/tasks/attachAgentStatus": {
      attachAgentStatus: (tasks) => {
        calls.push(["agent-status", tasks]);
        return agentDeferred.promise;
      },
    },
    "@/utils/controllers/tasks/attachOpenBlockingTasks": {
      attachOpenBlockingTasks: (tasks) => {
        calls.push(["open-blockers", tasks]);
        return blockersDeferred.promise;
      },
    },
  });

  const pending = getBoardTasks(15, 6, 6);
  await tick();

  assert.equal(calls.filter(([name]) => name === "shows-subtasks").length, 1);
  assert.equal(calls.filter(([name]) => name === "tasks").length, 1);
  assert.equal(calls.some(([name]) => name === "agent-status" || name === "open-blockers"), false);

  tasksDeferred.resolve([{ id: 101 }]);
  await tick();

  assert.equal(calls.some(([name]) => name === "agent-status"), false);

  showsDeferred.resolve(false);
  await tick();

  assert.equal(calls.filter(([name]) => name === "agent-status").length, 1);
  assert.equal(calls.filter(([name]) => name === "open-blockers").length, 1);
  assert.equal(calls.some(([name]) => name === "waiting-on-users"), false);

  blockersDeferred.resolve([{ id: 101, blockingTasks: [] }]);
  await tick();

  assert.equal(calls.filter(([name]) => name === "waiting-on-users").length, 1);

  agentDeferred.resolve([
    { id: 101, agentStatus: { agentName: "RUNNER 11", at: "2026-10-29T06:00:00.000Z" } },
  ]);
  const result = await pending;

  assert.deepEqual(result, {
    status: 200,
    json: {
      project: {
        id: 15,
        project_view: {
          id: "project-view-15",
          default_view: { id: "default-view" },
        },
        sanitized: true,
      },
      tasks: [
        {
          id: 101,
          blockingTasks: [],
          waitingOnUser: null,
          agentStatus: { agentName: "RUNNER 11", at: "2026-10-29T06:00:00.000Z" },
        },
      ],
      allViews: ["my-view"],
    },
  });
});

test("parallel false keeps subtasks and agent status reads strictly serial", async () => {
  const calls = [];
  const project = { id: 15, project_view: { id: "project-view-15", allViews: [] } };
  const tasksDeferred = Promise.withResolvers();
  const blockersDeferred = Promise.withResolvers();
  const waitingDeferred = Promise.withResolvers();
  const agentDeferred = Promise.withResolvers();
  const showsDeferred = Promise.withResolvers();
  const prisma = {
    project: {
      findFirst: async (args) => {
        calls.push(["project", args]);
        return project;
      },
    },
    task: {
      findMany: async (args) => {
        calls.push(["tasks", args]);
        return tasksDeferred.promise;
      },
    },
  };
  const getBoardTasks = loadController(prisma, calls, {
    "@/lib/savedViews/boardDefaultSubtasks": {
      boardDefaultShowsSubtasks: () => {
        calls.push(["shows-subtasks"]);
        return showsDeferred.promise;
      },
    },
    "@/utils/controllers/tasks/attachAgentStatus": {
      attachAgentStatus: (tasks) => {
        calls.push(["agent-status", tasks]);
        return agentDeferred.promise;
      },
    },
    "@/utils/controllers/tasks/attachOpenBlockingTasks": {
      attachOpenBlockingTasks: (tasks) => {
        calls.push(["open-blockers", tasks]);
        return blockersDeferred.promise;
      },
    },
    "@/utils/controllers/tasks/attachWaitingOnUsers": {
      attachWaitingOnUsers: (tasks) => {
        calls.push(["waiting-on-users", tasks]);
        return waitingDeferred.promise;
      },
    },
  });

  const pending = getBoardTasks(15, 6, 6, { parallel: false });
  await tick();

  assert.equal(calls.filter(([name]) => name === "tasks").length, 1);
  assert.equal(calls.some(([name]) => name === "shows-subtasks"), false);
  assert.equal(calls.some(([name]) => name === "agent-status"), false);

  tasksDeferred.resolve([{ id: 101 }]);
  await tick();

  assert.equal(calls.filter(([name]) => name === "open-blockers").length, 1);
  assert.equal(calls.some(([name]) => name === "shows-subtasks"), false);
  assert.equal(calls.some(([name]) => name === "agent-status"), false);

  blockersDeferred.resolve([{ id: 101, blockingTasks: [] }]);
  await tick();

  assert.equal(calls.filter(([name]) => name === "waiting-on-users").length, 1);
  assert.equal(calls.some(([name]) => name === "shows-subtasks"), false);
  assert.equal(calls.some(([name]) => name === "agent-status"), false);

  waitingDeferred.resolve([{ id: 101, blockingTasks: [], waitingOnUser: null }]);
  await tick();

  assert.equal(calls.filter(([name]) => name === "agent-status").length, 1);
  assert.equal(calls.some(([name]) => name === "shows-subtasks"), false);

  agentDeferred.resolve([
    {
      id: 101,
      blockingTasks: [],
      waitingOnUser: null,
      agentStatus: { agentName: "RUNNER 11", at: "2026-10-29T06:00:00.000Z" },
    },
  ]);
  await tick();

  assert.equal(calls.filter(([name]) => name === "shows-subtasks").length, 1);

  showsDeferred.resolve(false);
  const result = await pending;

  assert.equal(result.status, 200);
  assert.deepEqual(result.json.tasks, [
    {
      id: 101,
      blockingTasks: [],
      waitingOnUser: null,
      agentStatus: { agentName: "RUNNER 11", at: "2026-10-29T06:00:00.000Z" },
    },
  ]);
});

test("rejecting task and subtasks reads return 500 without unhandled rejection", async () => {
  const calls = [];
  const unhandled = [];
  const onUnhandled = (reason) => {
    unhandled.push(reason);
  };
  const originalLog = console.log;
  console.log = () => {};
  const prisma = {
    project: {
      findFirst: async (args) => {
        calls.push(["project", args]);
        return { id: 15, project_view: { id: "project-view-15", allViews: [] } };
      },
    },
    task: {
      findMany: async () => {
        calls.push(["tasks"]);
        throw new Error("task read failed");
      },
    },
  };
  const getBoardTasks = loadController(prisma, calls, {
    "@/lib/savedViews/boardDefaultSubtasks": {
      boardDefaultShowsSubtasks: async () => {
        calls.push(["shows-subtasks"]);
        throw new Error("subtasks read failed");
      },
    },
  });

  process.on("unhandledRejection", onUnhandled);
  try {
    const result = await getBoardTasks(15, 6, 6);
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(result.status, 500);
    assert.equal(typeof result.json.message, "string");
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    console.log = originalLog;
  }
});
