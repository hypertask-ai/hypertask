const test = require("node:test");
const assert = require("node:assert/strict");
const prismaClient = require("@prisma/client");
const { loadModule } = require("./helpers/loadModule.cjs");

const sourceBoard = 1;
const targetBoard = 2;
const noop = async () => {};
const noRows = { findMany: async () => [], updateMany: noop, deleteMany: noop };

function project(record, select) {
  assert.ok(select, "every query names its columns");
  return Object.fromEntries(Object.entries(select).map(([key, nested]) => {
    const value = record[key];
    if (nested === true || value === null) return [key, value];
    return [key, Array.isArray(value) ? value.map((row) => project(row, nested.select)) : project(value, nested.select)];
  }));
}

function fixture() {
  const task = (id, parentTaskId, subTasks) => ({ id, projectId: sourceBoard, userId: 7, parentTaskId, dueDate: null, subTasks });
  const leaf = task(22, 21, []);
  const child = task(21, 20, [leaf]);
  const tasks = [task(20, null, [child]), child, leaf];
  const link = (taskId, removedAt = null) => ({ id: `link-${taskId}`, taskId, removedAt });
  const page = (id, parentPageId, links) => ({
    id, parentPageId, links, projectId: sourceBoard, contentHtml: "<p>unread</p>", contentText: "unread",
  });
  const pages = [
    page(100, null, [link(20), link(50, new Date(0))]),
    page(101, null, [link(20), link(50)]),
    page(102, 100, [link(50)]),
    page(103, 100, [link(21)]),
  ];
  const pageQueries = [], sectionQueries = [], movedTasks = [], indexed = [];
  const matches = (row, where) => {
    if (where.OR) return where.OR.some((part) => matches(row, part));
    if (where.id) return where.id.in.includes(row.id);
    if (where.parentPageId) return where.parentPageId.in.includes(row.parentPageId);
    const { taskId } = where.links.some;
    return row.links.some((entry) => entry.removedAt === null
      && (typeof taskId === "number" ? entry.taskId === taskId : taskId.in.includes(entry.taskId)));
  };
  const tx = {
    $queryRaw: async () => [],
    page: {
      findMany: async (query) => {
        pageQueries.push(query);
        return pages.filter((row) => matches(row, query.where)).map((row) => project({
          ...row, parentPage: pages.find((parent) => parent.id === row.parentPageId) ?? null,
        }, query.select));
      },
      updateMany: async ({ where, data }) => {
        for (const row of pages) if (matches(row, where)) Object.assign(row, data);
      },
    },
  };
  const prisma = {
    $transaction: async (work) => work(tx),
    task: {
      findUnique: async ({ where }) => structuredClone(tasks.find((row) => row.id === where.id)),
      findFirst: async () => null,
    },
    project: {
      findUnique: async () => ({ teamId: "team", uniqueIdentifier: "B", ownerId: 7 }),
      findFirst: async () => ({ id: targetBoard }),
    },
    section: {
      findUnique: async (query) => {
        sectionQueries.push(query);
        return project({ id: 3, projectId: targetBoard, section_title: "Todo", description: "unread" }, query.select);
      },
    },
    member: noRows, estimate: noRows, priority: noRows, savedContent: noRows, notification: noRows,
    assignees: noRows, follower: noRows, drafts: noRows, reminder: noRows, taskLabel: noRows,
  };
  const { moveTaskToDifferentBoard } = loadModule("src/utils/controllers/tasks/moveToDifferentBoard.ts", {
    "@prisma/client": prismaClient,
    "@/lib/prisma": { default: prisma },
    "@/utils/generateRank": { default: () => "rank" },
    "./getNextUniqueTaskIndex": { getNextUniqueTaskIndex: async () => 1 },
    "date-fns": { subMinutes: (date) => date },
    "@/utils/controllers/tasks/duedateQueue": { cancelDueDateJob: noop, scheduleDueDateJob: noop },
    "@/utils/controllers/tasks/single": {
      updateTaskSingle: async (data, _user, _agent, options) => {
        const before = tasks.find((row) => row.id === data.id);
        await options.onProjectChangedInTx(tx, before, { ...before, ...data });
        movedTasks.push({ id: data.id, section: data.section });
        return { status: 200, json: data };
      },
    },
    "@/lib/api/errorMessage": { toErrorMessage: (_body, fallback) => fallback },
    "@/utils/controllers/assignees/autoAssignForSection": { autoAssignForSection: async () => "ready" },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/controllers/projects/archivedBoardTickets": { archivedBoardTicketRefusal: async () => null },
    "../turbopuffer/turbopufferHelper": { upsertPageToTurbopuffer: async (id) => { indexed.push(id); } },
  });
  const move = () => moveTaskToDifferentBoard({
    taskId: 20, currentProjectId: sourceBoard, targetProjectId: targetBoard, targetSectionId: 3, currentUser: { id: 7 },
  });
  return { move, pages, pageQueries, sectionQueries, movedTasks, indexed };
}

test("a cross-board move transfers exclusive pages and detaches split children from narrowed page rows", async () => {
  const f = fixture();
  assert.equal((await f.move()).success, true);

  assert.deepEqual(f.pages.map(({ id, projectId, parentPageId }) => ({ id, projectId, parentPageId })), [
    { id: 100, projectId: targetBoard, parentPageId: null },
    { id: 101, projectId: sourceBoard, parentPageId: null },
    { id: 102, projectId: sourceBoard, parentPageId: null },
    { id: 103, projectId: targetBoard, parentPageId: 100 },
  ]);
  assert.deepEqual(f.indexed, [100, 103]);

  const transferSelect = { id: true, projectId: true, links: { select: { removedAt: true, taskId: true } } };
  assert.deepEqual(f.pageQueries.filter((query) => query.select.links), [
    { where: { id: { in: [100, 101] } }, select: transferSelect, relationLoadStrategy: "join" },
    { where: { id: { in: [103] } }, select: transferSelect, relationLoadStrategy: "join" },
  ]);
  assert.deepEqual(f.pageQueries.filter((query) => query.select.parentPage), [{
    where: { OR: [{ id: { in: [100, 101, 103] } }, { parentPageId: { in: [100, 101, 103] } }] },
    select: { id: true, projectId: true, parentPage: { select: { projectId: true } } },
    relationLoadStrategy: "join",
  }]);
});

test("moved subtasks take the destination section title from one narrowed section read", async () => {
  const f = fixture();
  assert.equal((await f.move()).success, true);
  assert.deepEqual(f.movedTasks, [{ id: 20, section: "Todo" }, { id: 21, section: "Todo" }, { id: 22, section: "Todo" }]);
  assert.deepEqual(f.sectionQueries, [{ where: { id: 3 }, select: { projectId: true, section_title: true } }]);
});
