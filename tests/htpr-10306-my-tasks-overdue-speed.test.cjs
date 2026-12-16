const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { NextRequest, NextResponse } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const NOW = new Date("2026-09-16T15:30:00.000Z");
const USER_ID = 7;

function loadOverdueCounts(options) {
  const calls = {
    projectFindMany: [],
    taskFindMany: [],
    sectionFindMany: [],
    listRunning: 0,
  };
  const prisma = {
    project: {
      findMany: async (args) => {
        calls.projectFindMany.push(args);
        return options.projects;
      },
    },
    task: {
      findMany: async (args) => {
        calls.taskFindMany.push(args);
        if (args.select && args.select.id) {
          const scopeKey = JSON.stringify(args.where.OR);
          const rowKey = scopeKey.includes("followers") ? "watching" : "mentioned";
          return (options.scopeRows && options.scopeRows[rowKey]) || [];
        }
        return options.mainTasks;
      },
    },
    section: {
      findMany: async (args) => {
        calls.sectionFindMany.push(args);
        return options.sections || [];
      },
    },
  };
  const loaded = loadModule("src/utils/controllers/tasks/myTasksOverdueCounts.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/timeTracking": {
      listRunning: async () => {
        calls.listRunning += 1;
        return [];
      },
    },
    "../projects/getAllMinimal": {
      extraMinimalProjectWhere: (userId) => ({ ownerId: userId }),
    },
  });
  return { ...loaded, calls };
}

function savedView(defaultConfig, id, patch = {}) {
  return {
    id,
    name: `View ${id}`,
    position: id,
    isDefault: false,
    config: {
      ...defaultConfig,
      ...patch,
      filters: {
        ...defaultConfig.filters,
        ...(patch.filters || {}),
      },
    },
  };
}

function prismaTask(overrides) {
  return {
    id: 1,
    projectId: 1,
    project: {
      id: 1,
      title: "Board",
      uniqueIdentifier: "BOARD",
      timeTrackingEnabled: false,
      stalenessEnabled: false,
      staleWarnDays: null,
      staleHotDays: null,
    },
    title: "Task",
    section: "Doing",
    sectionId: null,
    status: "Normal",
    userId: 8,
    deletedAt: null,
    dueDate: new Date("2026-09-15T09:00:00.000Z"),
    createdAt: "2026-09-01T10:00:00.000Z",
    updatedAt: "2026-09-10T10:00:00.000Z",
    priority: null,
    estimate: null,
    assignees: [],
    taskLabels: [],
    customFieldValues: [],
    savedContent: [],
    _count: { comments: 0 },
    notifications: [],
    ...overrides,
  };
}

function assignedRow(id, overrides = {}) {
  return {
    id,
    userId: USER_ID,
    agentId: null,
    snoozeUntil: null,
    user: null,
    agent: null,
    ...overrides,
  };
}

test("overdue counts push the cutoff into the task query and exit early when none are overdue", async () => {
  const { getMyTasksOverdueCounts, calls } = loadOverdueCounts({
    projects: [{ id: 1 }],
    mainTasks: [],
  });
  const views = [{ id: 10 }];
  const result = await getMyTasksOverdueCounts({
    userId: USER_ID,
    views,
    snoozeEnabled: true,
    applyFilterSettings: true,
    now: NOW,
    timeZone: "Asia/Tokyo",
  });

  assert.deepEqual(result, { all: 0, byViewId: { 10: 0 } });
  assert.equal(calls.listRunning, 1);
  assert.equal(calls.taskFindMany.length, 1);
  assert.equal(calls.sectionFindMany.length, 0);
  const query = calls.taskFindMany[0];
  assert.equal(query.where.AND[0].dueDate.lt.toISOString(), "2026-09-16T15:00:00.000Z");
  assert.deepEqual(query.where.AND[0].projectId, { in: [1] });
  assert.equal(query.where.AND[0].deletedAt, null);
  assert.equal(query.where.AND[0].status, "Normal");
  assert.deepEqual(query.omit, { description: true, descriptionJson: true });
  assert.deepEqual(query.include.description_, { select: { content: true } });
  assert.equal("description" in query.include, false);
  assert.equal("descriptionJson" in query.include, false);

  const utcResult = await getMyTasksOverdueCounts({
    userId: USER_ID,
    views,
    snoozeEnabled: false,
    applyFilterSettings: true,
    now: NOW,
  });
  assert.deepEqual(utcResult, { all: 0, byViewId: { 10: 0 } });
  const utcQuery = calls.taskFindMany[calls.taskFindMany.length - 1];
  assert.equal(utcQuery.where.AND[0].dueDate.lt.toISOString(), "2026-09-16T00:00:00.000Z");
});

test("overdue counts keep identical view, scope, snooze and done-section results", async () => {
  const { DEFAULT_MY_TASKS_VIEW_CONFIG } = loadModule("src/models/MyTasksView.ts");
  const tasks = [
    prismaTask({
      id: 1,
      sectionId: 11,
      assignees: [
        assignedRow(101, { snoozeUntil: new Date("2026-09-17T00:00:00.000Z") }),
      ],
    }),
    prismaTask({
      id: 2,
      sectionId: 12,
      assignees: [assignedRow(102)],
    }),
    prismaTask({
      id: 3,
      userId: USER_ID,
      sectionId: 11,
      assignees: [assignedRow(103, { userId: 9 })],
    }),
    prismaTask({
      id: 4,
      section: "Archived",
      assignees: [assignedRow(104)],
    }),
    prismaTask({
      id: 5,
      sectionId: 11,
      assignees: [assignedRow(105)],
    }),
  ];
  const sections = [
    { id: 11, projectId: 1, section_title: "Doing", isDone: false },
    { id: 12, projectId: 1, section_title: "Done", isDone: true },
    { id: 13, projectId: 1, section_title: "Archived", isDone: true },
  ];
  const views = [
    savedView(DEFAULT_MY_TASKS_VIEW_CONFIG, 20),
    savedView(DEFAULT_MY_TASKS_VIEW_CONFIG, 21, { scopes: ["assigned", "created"] }),
    savedView(DEFAULT_MY_TASKS_VIEW_CONFIG, 22, { filters: { showSnoozed: true } }),
    savedView(DEFAULT_MY_TASKS_VIEW_CONFIG, 23, { filters: { showDone: true } }),
    savedView(DEFAULT_MY_TASKS_VIEW_CONFIG, 24, { scopes: ["watching"] }),
    savedView(DEFAULT_MY_TASKS_VIEW_CONFIG, 25, { scopes: ["mentioned"] }),
  ];
  const { getMyTasksOverdueCounts, calls } = loadOverdueCounts({
    projects: [{ id: 1 }, { id: 2 }],
    mainTasks: tasks,
    sections,
    scopeRows: {
      watching: [{ id: 5 }],
      mentioned: [],
    },
  });

  const counts = await getMyTasksOverdueCounts({
    userId: USER_ID,
    viewsPromise: Promise.resolve(views),
    snoozeEnabled: true,
    applyFilterSettings: true,
    now: NOW,
    timeZone: "Asia/Tokyo",
  });

  assert.equal(counts.all, 1);
  assert.deepEqual(counts.byViewId, {
    20: 1,
    21: 2,
    22: 2,
    23: 3,
    24: 1,
    25: 0,
  });
  assert.equal(calls.sectionFindMany.length, 1);
  assert.deepEqual(calls.sectionFindMany[0].where, {
    projectId: { in: [1] },
    deleted: false,
  });
  const membershipCalls = calls.taskFindMany.filter((args) => args.select);
  assert.equal(membershipCalls.length, 2);
  for (const args of membershipCalls) {
    assert.deepEqual(args.where.id.in, [1, 2, 3, 4, 5]);
  }
});

test("My Tasks computes the nearest snooze in memory without a duplicate assignees query", async () => {
  const myTasksSource = fs.readFileSync(
    path.join(root, "src/utils/controllers/tasks/myTasks.ts"),
    "utf8",
  );
  assert.equal(myTasksSource.includes("prisma.assignees.findMany"), false);

  const nowMs = Date.now();
  const later = new Date(nowMs + 2 * 60 * 60 * 1000);
  const earlier = new Date(nowMs + 60 * 60 * 1000);
  const otherUserEarlier = new Date(nowMs + 10 * 60 * 1000);
  const agentEarlier = new Date(nowMs + 5 * 60 * 1000);
  const fixtures = [
    prismaTask({
      id: 1,
      dueDate: new Date(nowMs + 24 * 60 * 60 * 1000),
      assignees: [assignedRow(201, { snoozeUntil: later })],
    }),
    prismaTask({
      id: 2,
      dueDate: new Date(nowMs + 24 * 60 * 60 * 1000),
      assignees: [assignedRow(202, { snoozeUntil: earlier })],
    }),
    prismaTask({
      id: 3,
      dueDate: new Date(nowMs + 24 * 60 * 60 * 1000),
      assignees: [assignedRow(203)],
    }),
    prismaTask({
      id: 4,
      dueDate: new Date(nowMs + 24 * 60 * 60 * 1000),
      assignees: [assignedRow(204, { userId: 9, snoozeUntil: otherUserEarlier })],
    }),
    prismaTask({
      id: 5,
      dueDate: new Date(nowMs + 24 * 60 * 60 * 1000),
      assignees: [
        assignedRow(205, { agentId: "agent-1", snoozeUntil: agentEarlier }),
      ],
    }),
  ];
  let assigneeQueries = 0;
  const getMyTasks = loadModule("src/utils/controllers/tasks/myTasks.ts", {
    "@/lib/prisma": {
      __esModule: true,
      default: {
        task: {
          findMany: async () =>
            fixtures.map((task) => ({
              ...task,
              project: { ...task.project },
              assignees: task.assignees.map((row) => ({ ...row })),
            })),
        },
        assignees: {
          findMany: async () => {
            assigneeQueries += 1;
            throw new Error("duplicate snooze query");
          },
        },
        section: { findMany: async () => [] },
      },
    },
    "../projects/getAllMinimal": {
      __esModule: true,
      default: async () => ({ json: [{ id: 1 }] }),
    },
  }).default;

  const hidden = await getMyTasks(USER_ID, false, undefined, {
    throwOnError: true,
    snoozeEnabled: true,
  });
  assert.equal(assigneeQueries, 0);
  assert.equal(hidden.nearestSnoozeUntil, earlier.toISOString());
  assert.deepEqual(
    hidden.sections.flatMap((section) => section.items.map((item) => item.id)),
    [3, 4, 5],
  );

  const shown = await getMyTasks(USER_ID, false, undefined, {
    throwOnError: true,
    snoozeEnabled: true,
    showSnoozed: true,
  });
  assert.equal(assigneeQueries, 0);
  assert.equal(shown.nearestSnoozeUntil, null);
  assert.deepEqual(
    shown.sections.flatMap((section) => section.items.map((item) => item.id)),
    [1, 2, 3, 4, 5],
  );
});

test("overdue counts route starts the views query alongside the count work", async () => {
  const deferred = Promise.withResolvers();
  let observed;
  const { GET } = loadModule("src/app/api/my-tasks/overdue-counts/route.ts", {
    "next/server": { NextRequest, NextResponse },
    "@/lib/auth/getSessionUser": {
      getSessionUser: async () => ({ userId: USER_ID }),
    },
    "@/lib/myTasksTimeZone": { parseIanaTimeZone: () => "UTC" },
    "@/utils/controllers/tasks/myTasksViews": {
      getMyTasksViews: () => deferred.promise,
    },
    "@/utils/controllers/tasks/myTasksOverdueCounts": {
      getMyTasksOverdueCounts: async (args) => {
        observed = args;
        return { all: 2, byViewId: { 10: 1 } };
      },
    },
  });
  const pending = GET(
    new NextRequest(
      "https://app.hypertask.ai/api/my-tasks/overdue-counts?timeZone=UTC",
    ),
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(observed);
  assert.equal(observed.viewsPromise, deferred.promise);
  deferred.resolve([]);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { all: 2, byViewId: { 10: 1 } });
});
