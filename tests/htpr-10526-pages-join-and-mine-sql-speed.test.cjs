const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const updatedAt = new Date("2026-01-02T00:00:00.000Z");
const pageRow = (id) => ({
  id,
  publicId: `page-${id}`,
  title: `Page ${id}`,
  contentText: "Text",
  projectId: 15,
  project: { id: 15, title: "Board" },
  parentPageId: null,
  parentPage: null,
  updatedAt,
  task: null,
  links: [],
});

function pageHarness(findMany, searchIndex) {
  const calls = { findMany: [], index: [] };
  const service = load("src/utils/controllers/pages/pageService.ts", {
    "@/lib/prisma": {
      default: {
        page: {
          findMany: (args) => {
            calls.findMany.push(args);
            return findMany(args);
          },
        },
        project: { findMany: async () => [{ id: 15 }] },
      },
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/turbopuffer/pageSearch": {
      searchPagesInTurbopuffer: (args) => {
        calls.index.push(args);
        return searchIndex(args);
      },
    },
    "@/utils/controllers/turbopuffer/turbopufferHelper": {
      convertToPlain: (value) => value,
      deletePageFromTurbopuffer: async () => {},
      upsertPageToTurbopuffer: async () => {},
    },
    "@/utils/helperFunctions/markdownToHtml": { markdownToHtml: (value) => value },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (value) => value },
  });
  return { service, calls };
}

test("listPages joins every page read and skips ranked pages once literal matches reach the limit", async () => {
  const unfiltered = pageHarness(() => Promise.resolve([pageRow(1)]), () => Promise.resolve([]));
  assert.deepEqual((await unfiltered.service.listPages({ projectId: 15, userId: 6 })).map((page) => page.id), [1]);
  assert.equal(unfiltered.calls.findMany.length, 1);
  assert.equal(unfiltered.calls.findMany[0].relationLoadStrategy, "join");

  const mixed = pageHarness(
    (args) => Promise.resolve(args.where.id ? [pageRow(2)] : [pageRow(1)]),
    () => Promise.resolve([{ id: "2" }]),
  );
  const mixedResult = await mixed.service.listPages({ projectId: 15, userId: 6, query: "notes" });
  assert.deepEqual(mixedResult.map((page) => page.id), [1, 2]);
  assert.equal(mixed.calls.findMany.length, 2);
  assert.ok(mixed.calls.findMany.every((args) => args.relationLoadStrategy === "join"));

  const full = pageHarness(
    (args) => Promise.resolve(args.where.id ? [pageRow(51)] : Array.from({ length: 50 }, (_, index) => pageRow(index + 1))),
    () => Promise.resolve([{ id: "51" }]),
  );
  const fullResult = await full.service.listPages({ projectId: 15, userId: 6, query: "notes" });
  assert.equal(fullResult.length, 50);
  assert.equal(full.calls.findMany.length, 1);
  assert.equal(full.calls.findMany[0].where.id, undefined);
  assert.equal(full.calls.findMany[0].relationLoadStrategy, "join");
});

test("searchPages joins every page read and skips ranked pages once literal matches reach the limit", async () => {
  const mixed = pageHarness(
    (args) => Promise.resolve(args.where.id ? [pageRow(2)] : [pageRow(1)]),
    () => Promise.resolve([{ id: "2" }]),
  );
  const mixedResult = await mixed.service.searchPages({ query: "notes", projectIds: [15], userId: 6 });
  assert.deepEqual(mixedResult.map((page) => page.id), [1, 2]);
  assert.equal(mixed.calls.findMany.length, 2);
  assert.ok(mixed.calls.findMany.every((args) => args.relationLoadStrategy === "join"));

  const full = pageHarness(
    (args) => Promise.resolve(args.where.id ? [pageRow(51)] : Array.from({ length: 50 }, (_, index) => pageRow(index + 1))),
    () => Promise.resolve([{ id: "51" }]),
  );
  const fullResult = await full.service.searchPages({ query: "notes", projectIds: [15], userId: 6 });
  assert.equal(fullResult.length, 50);
  assert.equal(full.calls.findMany.length, 1);
  assert.equal(full.calls.findMany[0].where.id, undefined);
  assert.equal(full.calls.findMany[0].relationLoadStrategy, "join");
});

function summaryHarness(db) {
  return load("src/lib/mcp/tasks/myTasksSummary.ts", {
    "@/lib/prisma": { default: {} },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/mcp/boards/links": { buildMcpTaskUrl: () => "https://app.hypertask.ai/detail/project-15/1" },
    "@/lib/mcp/boards/columnRole": { columnRole: () => null },
  }).getMyTasksSummary;
}

test("getMyTasksSummary collapses totals and overdue into one raw aggregate query with rows", async () => {
  const rawQueries = [];
  let groupByCalls = 0;
  const findManyCalls = [];
  const db = {
    project: {
      findMany: async () => [
        { id: 15, title: "Board", name: "board" },
        { id: 42, title: null, name: "vetsak" },
      ],
    },
    section: { findMany: async () => [{ projectId: 42, section_title: "Done", isDone: true }] },
    $queryRaw: async (query) => {
      rawQueries.push(query);
      return [
        { projectId: 15, total: 5, overdue: 2 },
        { projectId: 42, total: 3, overdue: 1 },
      ];
    },
    task: {
      groupBy: async () => {
        groupByCalls += 1;
        return [];
      },
      findMany: (args) => {
        findManyCalls.push(args);
        return Promise.resolve([]);
      },
    },
  };
  const getMyTasksSummary = summaryHarness(db);
  const result = await getMyTasksSummary({
    userId: 6,
    overdueOnly: true,
    now: new Date("2026-08-06T00:00:00Z"),
    db,
  });
  assert.equal(result.success, true);
  assert.equal(result.total, 8);
  assert.equal(result.overdue_total, 3);
  assert.equal(rawQueries.length, 1);
  assert.equal(groupByCalls, 0);
  assert.equal(findManyCalls.length, 1);
  assert.equal(findManyCalls[0].relationLoadStrategy, "join");
  const sql = rawQueries[0].sql;
  assert.match(sql, /COUNT\(\*\) FILTER/);
  assert.ok(sql.includes('"Assignees"'));
  assert.ok(sql.includes('t."section" IS NOT NULL'));
  assert.ok(sql.includes('AND t."dueDate" <'));
  assert.deepEqual(
    result.boards.map((board) => [board.board, board.total, board.overdue]),
    [
      ["Board", 5, 2],
      ["vetsak", 3, 1],
    ],
  );
});

test("getMyTasksSummary reuses the totals groupBy for overdueOnly when raw SQL is unavailable", async () => {
  const groupByCalls = [];
  let findManyCalls = 0;
  const db = {
    project: { findMany: async () => [{ id: 15, title: "Board", name: "board" }] },
    section: { findMany: async () => [] },
    task: {
      groupBy: async (args) => {
        groupByCalls.push(args);
        return [{ projectId: 15, _count: { _all: 2 } }];
      },
      findMany: async () => {
        findManyCalls += 1;
        return [];
      },
    },
  };
  const getMyTasksSummary = summaryHarness(db);
  const result = await getMyTasksSummary({
    userId: 6,
    overdueOnly: true,
    now: new Date("2026-08-06T00:00:00Z"),
    db,
  });
  assert.equal(result.success, true);
  assert.equal(result.total, 2);
  assert.equal(result.overdue_total, 2);
  assert.equal(groupByCalls.length, 1);
  assert.equal(groupByCalls[0].where.dueDate.lt.toISOString(), "2026-08-06T00:00:00.000Z");
  assert.equal(findManyCalls, 1);
});
