const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadMatchLabelIds() {
  const source = fs.readFileSync(
    path.join(__dirname, "../src/lib/mcp/tasks/services.ts"),
    "utf8"
  );
  const start = source.indexOf("export function matchLabelIds");
  assert.notEqual(start, -1, "matchLabelIds must exist in services.ts");
  const end = source.indexOf("export async function resolveLabelIds");
  const snippet = source.slice(start, end).replace("export function", "function");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ht-label-resolution-"));
  const filename = path.join(directory, "matchLabelIds.ts");
  fs.writeFileSync(filename, `${snippet}\nmodule.exports = { matchLabelIds };`);
  try {
    return loadModule(filename).matchLabelIds;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const matchLabelIds = loadMatchLabelIds();

const LABELS = [
  { id: "2e164f24-uuid", value: "AI Task Writer" },
  { id: "098dbf4d-uuid", value: "AI" },
  { id: "32657035-uuid", value: "stale" },
  { id: "4927765d-uuid", value: null },
];

test("resolves a label by its exact name", () => {
  const { ids, unresolved } = matchLabelIds(LABELS, ["AI Task Writer"]);
  assert.deepEqual(ids, ["2e164f24-uuid"]);
  assert.deepEqual(unresolved, []);
});

test("resolves a label by uuid, as MCP callers already did", () => {
  const { ids, unresolved } = matchLabelIds(LABELS, ["32657035-uuid"]);
  assert.deepEqual(ids, ["32657035-uuid"]);
  assert.deepEqual(unresolved, []);
});

test("name matching ignores case and stray whitespace", () => {
  const { ids, unresolved } = matchLabelIds(LABELS, ["ai task writer", " AI "]);
  assert.deepEqual(ids, ["2e164f24-uuid", "098dbf4d-uuid"]);
  assert.deepEqual(unresolved, []);
});

test("a tag swap keeps the two tags distinct", () => {
  const remove = matchLabelIds(LABELS, ["AI Task Writer"]);
  const add = matchLabelIds(LABELS, ["AI"]);
  assert.deepEqual(remove.ids, ["2e164f24-uuid"]);
  assert.deepEqual(add.ids, ["098dbf4d-uuid"]);
  assert.notDeepEqual(remove.ids, add.ids);
});

test("reports unknown labels instead of silently dropping them", () => {
  const { ids, unresolved } = matchLabelIds(LABELS, ["AI", "Nonexistent"]);
  assert.deepEqual(ids, ["098dbf4d-uuid"]);
  assert.deepEqual(unresolved, ["Nonexistent"]);
});

test("deduplicates when a label is named twice", () => {
  const { ids } = matchLabelIds(LABELS, ["AI", "ai", "098dbf4d-uuid"]);
  assert.deepEqual(ids, ["098dbf4d-uuid"]);
});
