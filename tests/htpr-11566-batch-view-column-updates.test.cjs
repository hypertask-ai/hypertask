const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const backlog = { id: 1, section_title: "Backlog", ranking: "A1", visibility: true };
const doing = { id: 2, section_title: "Doing", ranking: "A2", visibility: true };
const done = { id: 3, section_title: "Done", ranking: "A3", visibility: false };

function harness({ views, sections = [], bulk = true }) {
  const bulkWrites = [];
  const singleWrites = [];
  const transactionOptions = [];
  let inTransaction = false;
  const tx = {
    $queryRaw: async () => [],
    section: { findMany: async () => sections },
    view: {
      findMany: async () => views,
      update: async (args) => {
        assert.equal(inTransaction, true);
        singleWrites.push(args);
        return { id: args.where.id };
      },
    },
  };
  if (bulk) {
    tx.$executeRaw = async (strings, ...values) => {
      assert.equal(inTransaction, true);
      bulkWrites.push({ sql: strings.join("?").replace(/\s+/g, " ").trim(), values });
      return values[0].length;
    };
  }
  const prisma = {
    $transaction: async (run, options) => {
      transactionOptions.push(options);
      inTransaction = true;
      try {
        return await run(tx);
      } finally {
        inTransaction = false;
      }
    },
  };
  const helpers = loadModule("src/utils/controllers/section/viewHelpers.ts", {
    "@/lib/prisma": { default: prisma },
  });
  return { helpers, bulkWrites, singleWrites, transactionOptions };
}

test("HTPR-11566: several views are written by one parameterized statement", async () => {
  const h = harness({
    views: [
      { id: "a", board_columns_view: [backlog, doing] },
      { id: "b", board_columns_view: [doing, done] },
      { id: "only-removed", board_columns_view: [doing] },
      { id: "empty", board_columns_view: [] },
      { id: "missing", board_columns_view: null },
    ],
    sections: [backlog, doing, done].map(({ visibility, ...section }) => section),
  });

  await h.helpers.removeSectionFromAllViews(2, 15);

  assert.equal(h.bulkWrites.length, 1);
  assert.deepEqual(h.singleWrites, []);
  assert.equal(h.transactionOptions.length, 1);
  const [{ sql, values }] = h.bulkWrites;
  assert.equal(
    sql,
    'UPDATE "View" AS v SET "board_columns_view" = u."board_columns_view" FROM unnest(?::text[], ?::jsonb[]) AS u("id", "board_columns_view") WHERE v."id" = u."id"',
  );
  assert.equal(values.length, 2);
  const [ids, columnsJson] = values;
  assert.deepEqual(ids, ["a", "b", "only-removed", "empty", "missing"]);
  assert.ok(columnsJson.every((value) => typeof value === "string"));
  const columns = columnsJson.map((value) => JSON.parse(value));
  assert.deepEqual(columns.slice(0, 3), [[backlog], [done], []]);
  assert.deepEqual(columns[3].map((column) => column.id), [1, 3]);
  assert.deepEqual(columns[4].map((column) => column.id), [1, 3]);
});

test("HTPR-11566: a single view keeps the narrowed update", async () => {
  const h = harness({ views: [{ id: "a", board_columns_view: [backlog, doing] }] });

  await h.helpers.updateSectionInAllViews(15, 2, { section_title: "In Progress" });

  assert.deepEqual(h.bulkWrites, []);
  assert.deepEqual(h.singleWrites, [
    {
      where: { id: "a" },
      data: { board_columns_view: [backlog, { ...doing, section_title: "In Progress" }] },
      select: { id: true },
    },
  ]);
});

test("HTPR-11566: several views fall back to narrowed updates without $executeRaw", async () => {
  const h = harness({
    bulk: false,
    views: [
      { id: "a", board_columns_view: [backlog, doing] },
      { id: "b", board_columns_view: [doing, done] },
    ],
  });

  await h.helpers.removeSectionFromAllViews(2, 15);

  assert.deepEqual(h.singleWrites, [
    { where: { id: "a" }, data: { board_columns_view: [backlog] }, select: { id: true } },
    { where: { id: "b" }, data: { board_columns_view: [done] }, select: { id: true } },
  ]);
});

test("HTPR-11566: a board without views writes nothing", async () => {
  const h = harness({ views: [] });

  await h.helpers.removeSectionFromAllViews(2, 15);

  assert.deepEqual(h.bulkWrites, []);
  assert.deepEqual(h.singleWrites, []);
});
