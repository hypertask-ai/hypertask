const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const routeSource = fs.readFileSync(
  path.join(root, "src/lib/mcp/operations/tasks/operation.ts"),
  "utf8",
);
const helperSource = fs.readFileSync(
  path.join(root, "src/lib/mcp/operations/tasks/taskOperationHelpers.ts"),
  "utf8",
);
const listQuerySource = fs.readFileSync(path.join(root, "src/lib/mcp/listQuery.ts"), "utf8");

function slice(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, startMarker);
  assert.notEqual(end, -1, endMarker);
  return source.slice(start, end);
}

function loadFinder() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ht-mcp-date-filter-"));
  const filename = path.join(directory, "dateFilter.ts");
  fs.writeFileSync(filename, [
    slice(listQuerySource, "export function parseUpdatedSince", "export function parseNumericCursor"),
    slice(helperSource, "function findInvalidDateParam", "function isLabelIdParam"),
    "module.exports = { findInvalidDateParam };",
  ].join("\n"));
  try {
    return loadModule(filename).findInvalidDateParam;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("names the first unparseable date filter", () => {
  const find = loadFinder();
  assert.equal(find({ updated_since: "not-a-date" }), "updated_since");
  assert.equal(find({ updated_since: "2026-10-14", created_since: "nope" }), "created_since");
  assert.equal(find({ due_date_before: "tomorrow-ish" }), "due_date_before");
});

test("accepts valid dates and missing filters", () => {
  const find = loadFinder();
  assert.equal(
    find({
      updated_since: "2026-10-14T03:00:00Z",
      created_since: "2026-10-14",
      due_date_before: undefined,
      due_date_after: "",
    }),
    null,
  );
});

test("the list handler rejects bad dates before building the Prisma where", () => {
  const check = routeSource.indexOf("findInvalidDateParam({");
  const query = routeSource.indexOf("gte: new Date(updatedSince)");
  assert.notEqual(check, -1);
  assert.ok(check < query, "date validation must run before the date filters are used");
});
