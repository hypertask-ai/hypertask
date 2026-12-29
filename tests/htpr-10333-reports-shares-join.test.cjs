const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const prismaClientStub = {
  Prisma: { PrismaClientKnownRequestError: class extends Error {}, sql: () => ({}) },
};

const loadReportService = (prisma) =>
  loadModule("src/utils/controllers/reports/reportService.ts", {
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/pages/htmlCanvas": { extractCanvasText: (html) => html },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "@prisma/client": prismaClientStub,
  });

const loadSharedTask = (prisma) =>
  loadModule("src/utils/controllers/tasks/getSharedTask.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (value) => value },
    "@/lib/tasks/waitingOnActivitySql": { visibleWaitingOnActivity: () => ({}) },
    "@/lib/tasks/redactWaitingActivities": { scrubStoredTaskSummary: async (content) => content },
    "@/lib/agents/publicAgent": { PRIVATE_AGENT_DISPLAY_NAME: "Private agent", redactAgentIdentitiesForPublicShare: (v) => v },
    "@prisma/client": prismaClientStub,
  });

test("reportService omits body blobs in listings and uses joined loading across reads", async () => {
  const updatedAt = new Date("2026-01-02T03:04:05.000Z");
  const row = {
    id: 11, slug: "weekly-summary", title: "Weekly Summary", description: "Summary",
    projectId: 7, updatedAt, agentId: null,
    project: { id: 7, title: "beta-board", name: "zeta-board" },
    createdBy: { displayName: "Avery", email: "avery@example.test", photoURL: null },
    agent: null,
  };
  const calls = { listAll: null, get: null, list: null };
  const prisma = {
    report: {
      findMany: async (args) => {
        if (args.select) { calls.listAll = args; return [row]; }
        calls.list = args;
        return [];
      },
      findFirst: async (args) => { calls.get = args; return row; },
    },
    project: {
      findMany: async () => [{ id: 7, title: "beta-board", name: "zeta-board" }, { id: 2, title: null, name: "alpha-board" }],
      findFirst: async () => ({ id: 7, title: "beta-board", name: "zeta-board" }),
    },
  };

  const { listAllReportsForUser, getReport, listReports } = loadReportService(prisma);
  const all = await listAllReportsForUser(42);
  assert.equal(calls.listAll.relationLoadStrategy, "join");
  assert.equal(calls.listAll.include, undefined);
  assert.equal(Object.hasOwn(calls.listAll.select, "bodyHtml"), false);
  assert.equal(Object.hasOwn(calls.listAll.select, "bodyText"), false);
  assert.equal(all.reports[0].href, "/report/project-7/weekly-summary");
  assert.deepEqual(all.builtins.map((b) => b.boardName), ["alpha-board", "beta-board"]);

  const one = await getReport({ userId: 42, projectId: 7, slug: "weekly-summary" });
  assert.equal(calls.get.relationLoadStrategy, "join");
  assert.equal(one.boardName, "beta-board");

  assert.deepEqual(await listReports({ userId: 42, projectId: 7 }), []);
  assert.equal(calls.list.relationLoadStrategy, "join");
});

test("share getProject uses joined loading and overlaps boardDefaultShowsSubtasks", async () => {
  const calls = { project: [], subtasks: [] };
  let releaseProject;
  const projectGate = new Promise((resolve) => { releaseProject = resolve; });
  const prisma = {
    invite: { findFirst: async () => ({ expired: false, projectId: 10, userId: 7 }) },
    project: {
      findFirst: async (args) => { calls.project.push(args); await projectGate; return { id: 10, tasks: [] }; },
    },
  };
  const { default: getProject } = loadModule("src/utils/controllers/share/getProject.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (v) => v },
    "@/utils/helperFunctions/helperFunctions": { getCurrentProject: () => null },
    "@/utils/helperFunctions/Views/FilterHelperFunctions": { getFilteredSections: (v) => v },
    "@/utils/helperFunctions/Views/SubtaskHelperFunction": { getAppliedSubtaskSections: (v) => v },
    "@/utils/helperFunctions/Views/EmptySectionsHelperFunction": { getFilteredEmptySections: (v) => v },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeProjectBoardFilters: (v) => v },
    "../projects/getAllIncludes": { getProjectViewBaseInclude: () => ({}) },
    "@/lib/savedViews/boardDefaultSubtasks": {
      boardDefaultShowsSubtasks: async (userId) => { calls.subtasks.push(userId); releaseProject(); return false; },
    },
  });

  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("boardDefaultShowsSubtasks did not overlap project query")), 1000);
  });
  const result = await Promise.race([getProject("share-1"), timeout]);
  clearTimeout(timer);

  assert.equal(result.status, 200);
  assert.deepEqual(calls.subtasks, [7]);
  assert.equal(calls.project[0].relationLoadStrategy, "join");
});

test("getSharedTaskInfo and checkIfBoardMember join relations with slim selects", async () => {
  let sharedArgs;
  const { getSharedTaskInfo } = loadSharedTask({
    taskSharing: {
      findFirst: async (args) => { sharedArgs = args; return {
        id: "s1",
        task: {
          id: 1, projectId: 7, Task_Summary: [], subTasks: [], parentTask: null,
          description_: null, priority: null, estimate: null,
          project: { id: 7, name: "board", title: "Board" },
          user: { displayName: "Avery", photoURL: null },
        },
      }; },
    },
  });
  assert.equal((await getSharedTaskInfo("s1")).id, "s1");
  assert.equal(sharedArgs.relationLoadStrategy, "join");

  for (const [name, project, expected] of [
    ["owner", { id: 10, ownerId: 7, members: [] }, 200],
    ["member", { id: 10, ownerId: 99, members: [{ id: 3 }] }, 200],
    ["non-member", { id: 10, ownerId: 99, members: [] }, 201],
    ["missing", null, 400],
  ]) {
    const calls = { project: [], member: [] };
    const { checkIfBoardMember } = loadSharedTask({
      project: { findFirst: async (args) => { calls.project.push(args); return project; } },
      member: { findFirst: async (args) => { calls.member.push(args); return null; } },
    });
    assert.equal(await checkIfBoardMember(7, 10), expected, name);
    assert.equal(calls.project.length, 1, name);
    assert.equal(calls.project[0].relationLoadStrategy, "join", name);
    assert.deepEqual(calls.project[0].select, {
      id: true,
      ownerId: true,
      members: { where: { userId: 7, agentId: null }, select: { id: true }, take: 1 },
    }, name);
    assert.equal(calls.project[0].include, undefined, name);
    assert.equal(calls.member.length, 0, name);
  }
});
