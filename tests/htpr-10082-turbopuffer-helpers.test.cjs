const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const helpers = load("src/utils/controllers/turbopuffer/turbopufferFormatHelpers.ts");

test("project filters deduplicate integers and only narrow to allowed projects", () => {
  assert.equal(helpers.buildProjectFilter([]), null);
  assert.deepEqual(helpers.buildProjectFilter([1, 1, 2, 1.5, NaN], 2), ["projectId", "Eq", 2]);
  assert.deepEqual(helpers.buildProjectFilter([1, 2], 3), ["projectId", "In", [1, 2]]);
  assert.equal(helpers.combineFilters([null]), undefined);
  assert.deepEqual(helpers.combineFilters([["a"], null, ["b"]]), ["And", [["a"], ["b"]]]);
});

test("text formatting preserves preview decoding and overlapping chunks", () => {
  assert.equal(helpers.convertToPlain("<p>A &amp; B</p>"), "A &amp; B");
  assert.equal(helpers.searchPreviewText("<p>A &amp; B</p>"), "A & B");
  assert.deepEqual(helpers.chunkText("  abcdef\n ghij  ", 5, 2), ["abcde", "def g", " ghij"]);
  assert.deepEqual(helpers.chunkText(" \n ", 5, 2), []);
  assert.equal(helpers.buildSearchText("one", "", "two"), "one two");
});

test("row formatting keeps extra fields and handles missing values and dates", () => {
  const row = helpers.normalizeTaskRow({ id: 7, projectId: "15", uniqueIndex: "8", title: null, descriptionText: "<b>A &amp; B</b>", extra: true });
  assert.equal(row.id, "7");
  assert.equal(row.projectId, 15);
  assert.equal(row.uniqueIndex, 8);
  assert.equal(row.title, "");
  assert.equal(row.descriptionText, "A & B");
  assert.equal(row.extra, true);
  assert.equal(helpers.toIsoString("2026-01-01"), "2026-01-01T00:00:00.000Z");
  assert.equal(helpers.toIsoString("invalid"), "invalid");
  assert.equal(helpers.dateValue("invalid"), 0);
});
