const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const READER = 6;
const ACCESS = { accessFor: READER };
const TASKS = [
  { id: 1, projectId: 15, status: "Normal" },
  { id: 2, projectId: 15, status: "Archive" },
  { id: 3, projectId: 15, status: "Deleted" },
];
const LIVE_IDS = [1, 2];
const ALL_IDS = [1, 2, 3];
const FLAG = "htpr-11146-hide-trashed-nested";
const flags = (enabled) => ({ "@/lib/flags": stubFlags({ [FLAG]: enabled }) });

const { liveTaskWhere } = loadModule("src/lib/db/liveTaskWhere.ts");
const access = { "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ACCESS, getProjectWhere: () => ACCESS } };
const ids = (rows) => rows.map(({ id }) => id);

function matching(where) {
  if (where?.status === undefined) return TASKS;
  assert.deepEqual(Object.keys(where.status), ["not"]);
  return TASKS.filter(({ status }) => status !== where.status.not);
}

const nested = (relation) => matching(relation === true ? undefined : relation.where);

function prismaStub(client) {
  return { "@/lib/prisma": { __esModule: true, default: client } };
}

function savedContentStub(enabled) {
  const queries = [];
  const client = {
    project: { findMany: async () => [{ id: 15 }] },
    savedContent: {
      findMany: async (query) => {
        queries.push(query);
        return matching(query.where.task).map((task) => ({ id: task.id, taskId: task.id, task, comment: { taskId: task.id } }));
      },
    },
  };
  return { queries, stubs: { ...prismaStub(client), ...access, ...flags(enabled) } };
}

test("liveTaskWhere drops only trashed tickets", () => {
  assert.deepEqual(liveTaskWhere(), { status: { not: "Deleted" } });
});

for (const usesFallbackBoard of [false, true]) {
  test(`the next board comes back without its trashed tickets (fallback=${usesFallbackBoard})`, async () => {
    const { default: getFirst } = loadModule("src/utils/controllers/projects/getFirst.ts", {
      ...access,
      ...prismaStub({
        user: { findUnique: async () => ({ id: READER }) },
        project: {
          findFirst: async ({ where, include }) =>
            usesFallbackBoard && where.googleAccount ? null : { id: 15, tasks: nested(include.tasks) },
        },
      }),
      "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeProjectBoardFilters: (project) => project },
      "./getAll": { getProjectViewInclude: () => true },
    });
    const { status, json } = await getFirst(READER, { withTasks: true });
    assert.equal(status, 200);
    assert.deepEqual(ids(json.tasks), LIVE_IDS);
  });
}

for (const searchQuery of ["", "term"]) {
  test(`linkable tickets list only live subtasks (query=${JSON.stringify(searchQuery)})`, async () => {
    const { default: searchForOrphanTasks } = loadModule("src/utils/controllers/tasks/getOrphanTasks.ts", prismaStub({
      task: { findMany: async ({ select }) => [{ id: 9, projectId: 15, subTasks: nested(select.subTasks) }] },
    }));
    const { json } = await searchForOrphanTasks(15, 42, searchQuery);
    assert.deepEqual(ids(json[0].subTasks), LIVE_IDS);
  });
}

for (const [enabled, expected] of [[true, LIVE_IDS], [false, ALL_IDS]]) {
  test(`personal and team pins follow the flag (enabled=${enabled})`, async () => {
    const { queries, stubs } = savedContentStub(enabled);
    const { getAllPinned } = loadModule("src/utils/controllers/savedContent/getAllPinned.ts", stubs);
    const { json } = await getAllPinned(READER);
    assert.deepEqual(ids(json.personalPins), expected);
    assert.deepEqual(ids(json.teamPins), expected);
    for (const { where } of queries) assert.equal(where.task.project, ACCESS);
  });

  test(`starred comments follow the flag and starred tickets always hide trash (enabled=${enabled})`, async () => {
    const { queries, stubs } = savedContentStub(enabled);
    const { getAllStarred } = loadModule("src/utils/controllers/savedContent/getAllStarred.ts", stubs);
    const { json } = await getAllStarred(READER);
    assert.deepEqual(ids(json.starredTasks), LIVE_IDS);
    assert.deepEqual(ids(json.pinnedComments), expected);
    for (const { where } of queries) assert.equal(where.task.project, ACCESS);
  });

  test(`the comment count follows the flag (enabled=${enabled})`, async () => {
    const { default: commentsGetCount } = loadModule("src/utils/controllers/comments/getCount.ts", {
      ...access,
      ...flags(enabled),
      ...prismaStub({
        comment: {
          count: async ({ where }) => {
            assert.equal(where.task.project, ACCESS);
            return matching(where.task).length;
          },
        },
      }),
    });
    assert.deepEqual(await commentsGetCount(READER), { status: 200, json: expected.length });
  });

  test(`related tickets in both directions follow the flag and keep board access (enabled=${enabled})`, async () => {
    const includes = [];
    const { fetchTaskDetail } = loadModule("src/utils/controllers/taskDetail/load.ts", {
      ...flags(enabled),
      ...prismaStub({ task: { findFirst: async ({ include }) => { includes.push(include); return null; } } }),
      ...access,
      "@prisma/client": require("@prisma/client"),
      "@vercel/functions": {},
      "@/lib/realtime/server": {},
      "@/lib/mcp/tasks/resolveTask": {},
      "@/lib/cycles": { CYCLE_WINDOW_SIZE: 4 },
      "@/lib/pullRequests/taskPullRequests": {},
      "@/lib/agents/publicAgent": { publicAgentSelect: {} },
      "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}), accessibleAgentMembershipWhere: () => ({}) },
      "@/utils/controllers/notifications/visibleInboxScope": { visibleUserInboxWhere: () => ({}) },
      "./linkedPages": { linkedPages: async () => undefined },
      "@/utils/controllers/tasks/attachAgentStatus": {},
    });
    assert.equal(await fetchTaskDetail("project-15", 7, READER), null);
    const [{ relatedToTasks, relatedFromTasks }] = includes;
    for (const where of [relatedToTasks.where.sourceTask, relatedFromTasks.where.targetTask]) {
      assert.deepEqual(ids(matching(where)), expected);
      assert.equal(where.project, ACCESS);
    }
  });
}
