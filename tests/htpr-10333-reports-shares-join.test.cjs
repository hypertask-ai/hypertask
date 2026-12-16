const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const prismaNamespaceStub = {
  Prisma: {
    PrismaClientKnownRequestError: class extends Error {},
    sql: () => ({}),
  },
};

function loadReportService(prisma) {
  return loadModule("src/utils/controllers/reports/reportService.ts", {
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/pages/htmlCanvas": {
      extractCanvasText: (html) => html,
    },
    "@/utils/controllers/projects/getAllIncludes": {
      getProjectWhere: (userId) => ({ ownerId: userId }),
    },
    "@prisma/client": prismaNamespaceStub,
  });
}

function loadSharedTask(prisma) {
  return loadModule("src/utils/controllers/tasks/getSharedTask.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/tasks/sameBoardRelations": {
      stripForeignTaskRelations: (value) => value,
    },
    "@/lib/tasks/waitingOnActivitySql": {
      visibleWaitingOnActivity: () => ({}),
    },
    "@/lib/tasks/redactWaitingActivities": {
      scrubStoredTaskSummary: async (content) => content,
    },
    "@/lib/agents/publicAgent": {
      PRIVATE_AGENT_DISPLAY_NAME: "Private agent",
      redactAgentIdentitiesForPublicShare: (value) => value,
    },
    "@prisma/client": prismaNamespaceStub,
  });
}

test("listAllReportsForUser selects summaries without body blobs and uses joined loading", async () => {
  const updatedAt = new Date("2026-01-02T03:04:05.000Z");
  let reportArgs;
  const prisma = {
    report: {
      findMany: async (args) => {
        reportArgs = args;
        return [
          {
            id: 11,
            slug: "weekly-summary",
            title: "Weekly Summary",
            description: "A weekly summary",
            projectId: 7,
            updatedAt,
            agentId: null,
            project: { id: 7, title: "beta-board", name: "zeta-board" },
            createdBy: {
              displayName: "Avery",
              email: "avery@example.test",
              photoURL: "https://example.test/avery.png",
            },
            agent: null,
          },
        ];
      },
    },
    project: {
      findMany: async () => [
        { id: 7, title: "beta-board", name: "zeta-board" },
        { id: 2, title: null, name: "alpha-board" },
      ],
    },
  };

  const { listAllReportsForUser } = loadReportService(prisma);
  const result = await listAllReportsForUser(42);

  assert.equal(reportArgs.relationLoadStrategy, "join");
  assert.equal(reportArgs.include, undefined);
  assert.ok(reportArgs.select);
  assert.equal(Object.hasOwn(reportArgs.select, "bodyHtml"), false);
  assert.equal(Object.hasOwn(reportArgs.select, "bodyText"), false);
  assert.equal(reportArgs.select.id, true);
  assert.equal(reportArgs.select.slug, true);
  assert.equal(reportArgs.select.title, true);
  assert.equal(reportArgs.select.description, true);
  assert.equal(reportArgs.select.projectId, true);
  assert.equal(reportArgs.select.updatedAt, true);
  assert.equal(reportArgs.select.agentId, true);
  assert.deepEqual(reportArgs.select.project, {
    select: { id: true, title: true, name: true },
  });

  assert.deepEqual(result.reports, [
    {
      id: 11,
      slug: "weekly-summary",
      title: "Weekly Summary",
      description: "A weekly summary",
      projectId: 7,
      boardName: "beta-board",
      updatedAt,
      href: "/report/project-7/weekly-summary",
      creator: {
        kind: "user",
        name: "Avery",
        photoURL: "https://example.test/avery.png",
      },
    },
  ]);
  assert.deepEqual(result.builtins, [
    {
      projectId: 2,
      boardName: "alpha-board",
      title: "Velocity",
      description: "Throughput, lead time, and who is active",
      href: "/report/project-2/velocity",
    },
    {
      projectId: 7,
      boardName: "beta-board",
      title: "Velocity",
      description: "Throughput, lead time, and who is active",
      href: "/report/project-7/velocity",
    },
  ]);
});

test("getReport uses joined loading", async () => {
  let reportArgs;
  const prisma = {
    report: {
      findFirst: async (args) => {
        reportArgs = args;
        return {
          id: 11,
          slug: "weekly-summary",
          title: "Weekly Summary",
          description: "A weekly summary",
          projectId: 7,
          updatedAt: new Date("2026-01-02T03:04:05.000Z"),
          agentId: null,
          bodyHtml: "<p>Body</p>",
          bodyText: "Body",
          project: { id: 7, title: "beta-board", name: "zeta-board" },
          createdBy: {
            displayName: "Avery",
            email: "avery@example.test",
            photoURL: null,
          },
          agent: null,
        };
      },
    },
  };

  const { getReport } = loadReportService(prisma);
  const result = await getReport({
    userId: 42,
    projectId: 7,
    slug: "weekly-summary",
  });

  assert.equal(reportArgs.relationLoadStrategy, "join");
  assert.equal(result.boardName, "beta-board");
  assert.equal(result.href, "/report/project-7/weekly-summary");
  assert.deepEqual(result.creator, { kind: "user", name: "Avery" });
});

test("listReports uses joined loading", async () => {
  let reportArgs;
  const prisma = {
    project: {
      findFirst: async () => ({ id: 7, title: "beta-board", name: "zeta-board" }),
    },
    report: {
      findMany: async (args) => {
        reportArgs = args;
        return [];
      },
    },
  };

  const { listReports } = loadReportService(prisma);
  const result = await listReports({ userId: 42, projectId: 7 });

  assert.deepEqual(result, []);
  assert.equal(reportArgs.relationLoadStrategy, "join");
  assert.deepEqual(reportArgs.orderBy, { updatedAt: "desc" });
});

test("share getProject uses joined loading and overlaps boardDefaultShowsSubtasks with project loading", async () => {
  const calls = { invite: [], project: [], subtasks: [] };
  let releaseProject;
  const projectGate = new Promise((resolve) => {
    releaseProject = resolve;
  });

  const prisma = {
    invite: {
      findFirst: async (args) => {
        calls.invite.push(args);
        return { expired: false, projectId: 10, userId: 7 };
      },
    },
    project: {
      findFirst: async (args) => {
        calls.project.push(args);
        await projectGate;
        return { id: 10, tasks: [] };
      },
    },
  };

  const { default: getProject } = loadModule(
    "src/utils/controllers/share/getProject.ts",
    {
      "@/lib/prisma": { default: prisma },
      "@/lib/tasks/sameBoardRelations": {
        stripForeignTaskRelations: (value) => value,
      },
      "@/utils/helperFunctions/helperFunctions": {
        getCurrentProject: () => null,
      },
      "@/utils/helperFunctions/Views/FilterHelperFunctions": {
        getFilteredSections: (value) => value,
      },
      "@/utils/helperFunctions/Views/SubtaskHelperFunction": {
        getAppliedSubtaskSections: (value) => value,
      },
      "@/utils/helperFunctions/Views/EmptySectionsHelperFunction": {
        getFilteredEmptySections: (value) => value,
      },
      "@/utils/helperFunctions/Views/BoardFilterSanitizer": {
        sanitizeProjectBoardFilters: (value) => value,
      },
      "../projects/getAllIncludes": {
        getProjectViewBaseInclude: () => ({}),
      },
      "@/lib/savedViews/boardDefaultSubtasks": {
        boardDefaultShowsSubtasks: async (userId) => {
          calls.subtasks.push(userId);
          releaseProject();
          return false;
        },
      },
    }
  );

  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            "getProject did not start boardDefaultShowsSubtasks concurrently with project loading"
          )
        ),
      1000
    );
  });

  const result = await Promise.race([getProject("share-1"), timeout]);
  clearTimeout(timer);

  assert.equal(result.status, 200);
  assert.deepEqual(calls.subtasks, [7]);
  assert.equal(calls.project.length, 1);
  assert.equal(calls.project[0].relationLoadStrategy, "join");
});

test("getSharedTaskInfo uses joined loading", async () => {
  const calls = { taskSharing: [] };
  const prisma = {
    taskSharing: {
      findFirst: async (args) => {
        calls.taskSharing.push(args);
        return {
          id: "share-1",
          task: { id: "task-1", projectId: 7, Task_Summary: [] },
        };
      },
    },
  };

  const { getSharedTaskInfo } = loadSharedTask(prisma);
  const result = await getSharedTaskInfo("share-1");

  assert.equal(result.id, "share-1");
  assert.equal(calls.taskSharing.length, 1);
  assert.equal(calls.taskSharing[0].where.id, "share-1");
  assert.equal(calls.taskSharing[0].relationLoadStrategy, "join");
});

test("checkIfBoardMember slims selects and preserves membership statuses", async () => {
  const scenarios = [
    {
      name: "owner",
      project: { id: 10, ownerId: 7 },
      member: null,
      userId: 7,
      expected: 200,
      memberCalls: 0,
    },
    {
      name: "member",
      project: { id: 10, ownerId: 99 },
      member: { id: 3 },
      userId: 7,
      expected: 200,
      memberCalls: 1,
    },
    {
      name: "non-member",
      project: { id: 10, ownerId: 99 },
      member: null,
      userId: 7,
      expected: 201,
      memberCalls: 1,
    },
    {
      name: "missing project",
      project: null,
      member: null,
      userId: 7,
      expected: 400,
      memberCalls: 0,
    },
  ];

  for (const scenario of scenarios) {
    const calls = { project: [], member: [] };
    const prisma = {
      project: {
        findFirst: async (args) => {
          calls.project.push(args);
          return scenario.project;
        },
      },
      member: {
        findFirst: async (args) => {
          calls.member.push(args);
          return scenario.member;
        },
      },
    };

    const { checkIfBoardMember } = loadSharedTask(prisma);
    const status = await checkIfBoardMember(scenario.userId, 10);

    assert.equal(status, scenario.expected, scenario.name);
    assert.equal(calls.project.length, 1, scenario.name);
    assert.deepEqual(
      calls.project[0].select,
      { id: true, ownerId: true },
      scenario.name
    );
    assert.equal(calls.project[0].include, undefined, scenario.name);
    assert.equal(calls.member.length, scenario.memberCalls, scenario.name);
    if (calls.member.length > 0) {
      assert.deepEqual(calls.member[0].select, { id: true }, scenario.name);
      assert.equal(calls.member[0].include, undefined, scenario.name);
    }
  }
});
