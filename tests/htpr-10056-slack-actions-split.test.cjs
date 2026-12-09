const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const helpers = loadModule("src/lib/slack/actionHelpers.ts", {
  "@/lib/constants/constants": { PriorityConstants: [{ priority_index: 1, Priority_Value: "High" }] },
  "@/lib/mcp/tasks/mappers": { mapTaskToMcpGetResponse: (task, userId) => ({ ...task, totalComments: userId }) },
  "@/utils/helperFunctions/markdownToHtml": { markdownToHtml: (value) => `<p>${value}</p>` },
  "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (value) => value.replace("unsafe", "safe") },
});

test("Slack input helpers preserve coercion, limits and validation", () => {
  assert.equal(helpers.requiredString("  Task  ", "Title"), "Task");
  assert.throws(() => helpers.requiredString(" ", "Title"), /Title is required/);
  assert.deepEqual(helpers.optionalStringArray([" a ", "", 2]), [" a "]);
  assert.equal(helpers.requiredPositiveInt("8", "ID"), 8);
  assert.throws(() => helpers.requiredPositiveInt(1.5, "ID"), /positive integer/);
  assert.equal(helpers.clampLimit(undefined, 10), 10);
  assert.equal(helpers.clampLimit(99, 10), 20);
  assert.equal(helpers.clampLimit(-2, 10), 1);
  assert.equal(helpers.normalizeWritableStatus("archived"), "Archive");
  assert.throws(() => helpers.normalizeWritableStatus("deleted"), /Normal or Archive/);
  assert.equal(helpers.parseNullableDate(null), null);
  assert.equal(helpers.parseNullableDate(""), null);
  assert.equal(helpers.priorityToIndex(" HIGH "), 1);
  assert.throws(() => helpers.priorityToIndex("unknown"), /Priority must be/);
  assert.equal(helpers.parseOptionalDate("2026-12-01").toISOString(), "2026-12-01T00:00:00.000Z");
  assert.throws(() => helpers.parseNullableDate("invalid"), /Invalid due date/);
});

test("Slack mappers preserve public fields and compose stored HTML conversion", () => {
  assert.deepEqual(helpers.mapSlackTask({ title: "Task", ticketNumber: "HTPR-1", secret: true }, 42), {
    boardTitle: undefined, commentCount: 42, dueDate: undefined, priority: undefined,
    projectId: undefined, section: undefined, status: undefined, ticketNumber: "HTPR-1",
    title: "Task", uniqueIndex: undefined,
  });
  const user = { id: 42, displayName: null, photoURL: null };
  const activity = helpers.toActivityUser({ user });
  assert.equal(activity.id, 42);
  assert.equal(activity.displayName, undefined);
  assert.equal(activity.photoURL, undefined);
  assert.ok(activity.joinedAt instanceof Date);
  assert.deepEqual(user, { id: 42, displayName: null, photoURL: null });
  assert.equal(helpers.toStoredHtml("unsafe"), "<p>safe</p>");
});
