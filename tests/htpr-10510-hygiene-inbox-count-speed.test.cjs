const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function hygieneHarness({ raw }) {
  const calls = { count: 0, groupBy: 0, raw: [] };
  const project = {
    id: 15,
    section: [
      { id: 1, section_title: "Todo", isDone: null, wipLimit: 4 },
      { id: 2, section_title: "Done", isDone: true, wipLimit: null },
    ],
    labels: [],
    project_view: { allViews: [] },
  };
  const prisma = {
    project: { findFirst: async () => project },
    task: {
      count: async () => { calls.count += 1; return 3; },
      groupBy: async (args) => {
        calls.groupBy += 1;
        return [{ sectionId: 1, _count: { _all: args.where.updatedAt ? 1 : 4 } }];
      },
    },
  };
  if (raw) {
    prisma.$queryRaw = async (strings, ...values) => {
      calls.raw.push({ sql: strings.join(" ? "), values });
      return [
        { sectionId: null, openTickets: 2, staleTickets: 1, untaggedOpenTickets: 2 },
        { sectionId: 1, openTickets: 4, staleTickets: 1, untaggedOpenTickets: 1 },
      ];
    };
  }
  const { getBoardHygiene } = loadModule("src/utils/controllers/projects/hygiene.ts", {
    "@/lib/prisma": { default: prisma },
    "./getAllIncludes": { getProjectWhere: () => ({ ownerId: 6 }) },
  });
  return { getBoardHygiene, calls };
}

test("HTPR-10510: board hygiene uses one SQL FILTER aggregate and sums untagged across sections", async () => {
  const raw = hygieneHarness({ raw: true });
  const report = await raw.getBoardHygiene(15, 6, null, null);
  assert.equal(raw.calls.raw.length, 1);
  assert.equal(raw.calls.count, 0);
  assert.equal(raw.calls.groupBy, 0);
  assert.match(raw.calls.raw[0].sql, /COUNT\(\*\) FILTER \(WHERE NOT EXISTS/);
  assert.equal(report.untaggedOpenTickets, 3);
  assert.equal(report.columns.length, 1);
  assert.equal(report.columns[0].openTickets, 4);
  assert.equal(report.columns[0].staleTickets, 1);
  const fallback = hygieneHarness({ raw: false });
  const fallbackReport = await fallback.getBoardHygiene(15, 6, null, null);
  assert.equal(fallback.calls.count, 1);
  assert.equal(fallback.calls.groupBy, 2);
  assert.equal(fallbackReport.untaggedOpenTickets, 3);
  assert.equal(fallbackReport.columns[0].openTickets, 4);
  assert.equal(fallbackReport.columns[0].staleTickets, 1);
});

function commentHarness({ raw }) {
  const calls = { groupBy: 0, raw: [] };
  const prisma = {
    comment: {
      groupBy: async () => {
        calls.groupBy += 1;
        return [{ taskId: 7, _count: { _all: 2 } }];
      },
    },
  };
  if (raw) {
    prisma.$queryRaw = async (strings, ...values) => {
      calls.raw.push({ sql: strings.join(" ? "), values });
      return [{ taskId: 7, count: 2 }];
    };
  }
  const { userCommentCountsByTaskId } = loadModule("src/utils/controllers/tasks/userCommentCounts.ts", {
    "@/lib/prisma": { default: prisma },
  });
  return { userCommentCountsByTaskId, calls };
}

test("HTPR-10510: user comment counts use one lateral query and fall back to groupBy", async () => {
  const raw = commentHarness({ raw: true });
  assert.deepEqual(await raw.userCommentCountsByTaskId([7, 8]), new Map([[7, 2]]));
  assert.equal(raw.calls.groupBy, 0);
  assert.equal(raw.calls.raw.length, 1);
  assert.match(raw.calls.raw[0].sql, /CROSS JOIN LATERAL/);
  const fallback = commentHarness({ raw: false });
  assert.deepEqual(await fallback.userCommentCountsByTaskId([7, 8]), new Map([[7, 2]]));
  assert.equal(fallback.calls.groupBy, 1);
});
