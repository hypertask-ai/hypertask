const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const REAL_MODEL_PAYLOAD = {
  task_id: 22802,
  ticket_number: "",
  unique_index: 1,
  project_id: 2038,
  title: "Probe swap task",
  description: "",
  priority: "No Priority",
  due_date: null,
  status: "Normal",
  section: 1,
  labels: [],
  add_labels: ["AI"],
  remove_labels: ["AI Task Writer"],
};

const UPDATE_FIELDS = [
  "title",
  "description",
  "labels",
  "add_labels",
  "remove_labels",
  "ticket_number",
  "due_date",
];

function loadDropEmptyPadding() {
  const { dropEmptyPadding } = loadModule("src/lib/ai/tools/execution.ts", new Proxy({}, { has: () => true, get: () => ({}) }));
  assert.equal(typeof dropEmptyPadding, "function", "dropEmptyPadding must exist in the chat route");
  return dropEmptyPadding;
}

const dropEmptyPadding = loadDropEmptyPadding();

test("empty labels padding is dropped, so a tag swap cannot wipe the task's tags", () => {
  const cleaned = dropEmptyPadding(REAL_MODEL_PAYLOAD, UPDATE_FIELDS);
  assert.equal("labels" in cleaned, false);
  assert.deepEqual(cleaned.add_labels, ["AI"]);
  assert.deepEqual(cleaned.remove_labels, ["AI Task Writer"]);
});

test("empty description padding is dropped, so an update cannot blank the description", () => {
  const cleaned = dropEmptyPadding(REAL_MODEL_PAYLOAD, UPDATE_FIELDS);
  assert.equal("description" in cleaned, false);
});

test("empty ticket_number padding is dropped so it cannot poison task resolution", () => {
  const cleaned = dropEmptyPadding(REAL_MODEL_PAYLOAD, UPDATE_FIELDS);
  assert.equal("ticket_number" in cleaned, false);
  assert.equal(cleaned.task_id, 22802);
});

test("due_date: null still clears the date -- null is intent, not padding", () => {
  const cleaned = dropEmptyPadding({ due_date: null }, UPDATE_FIELDS);
  assert.equal("due_date" in cleaned, true);
  assert.equal(cleaned.due_date, null);
});

test("real values are never dropped", () => {
  const cleaned = dropEmptyPadding(
    { title: "Real title", labels: ["AI"], description: "<p>text</p>" },
    UPDATE_FIELDS
  );
  assert.equal(cleaned.title, "Real title");
  assert.deepEqual(cleaned.labels, ["AI"]);
  assert.equal(cleaned.description, "<p>text</p>");
});

test("a whitespace-only string counts as padding, not content", () => {
  const cleaned = dropEmptyPadding({ title: "   " }, UPDATE_FIELDS);
  assert.equal("title" in cleaned, false);
});

test("an explicit full-replace label set still replaces", () => {
  const cleaned = dropEmptyPadding({ labels: ["AI", "stale"] }, UPDATE_FIELDS);
  assert.deepEqual(cleaned.labels, ["AI", "stale"]);
});
