const assert = require("node:assert/strict");
const test = require("node:test");
const { createJiti } = require("jiti");
const jiti = createJiti(__filename, { alias: { "@": require("node:path").join(__dirname, "../src") } });
const { parseCalendarDate, formatCalendarDate, canonicalCalendarViewState, DEFAULT_CALENDAR_VIEW_STATE, taskMatchesFilters } = jiti("../src/hooks/Calendar/calendarViewHelpers.ts");
const { buildCalendarTaskFilterSets } = jiti("../src/hooks/Calendar/calendarTaskFilters.ts");

test("calendar dates preserve local days and reject invalid dates", () => {
  assert.equal(formatCalendarDate(parseCalendarDate("2024-02-29")), "2024-02-29");
  for (const value of [null, "", "2023-02-29", "2024-04-31", "2024-13-01", "2024-2-01", "0099-01-01"]) {
    assert.equal(parseCalendarDate(value), null);
  }
});

test("view normalization sorts copies and deduplicates projects", () => {
  const state = { ...DEFAULT_CALENDAR_VIEW_STATE, checkedProjects: [3, 1, 3], taskFilters: { ...DEFAULT_CALENDAR_VIEW_STATE.taskFilters, priority: [2, 1] } };
  const result = canonicalCalendarViewState(state);
  assert.deepEqual(result.checkedProjects, [1, 3]);
  assert.deepEqual(result.taskFilters.priority, [1, 2]);
  assert.deepEqual(state.taskFilters.priority, [2, 1]);
});

test("task filters preserve empty, ALL, ANY, and person versus agent matching", () => {
  const matches = (task, overrides) => {
    const filters = { ...DEFAULT_CALENDAR_VIEW_STATE.taskFilters, ...overrides };
    return taskMatchesFilters(task, filters, buildCalendarTaskFilterSets(filters), 7);
  };
  assert.equal(matches({}, {}), true);
  assert.equal(matches({ priority: { priority_index: 2 } }, { priority: [2], size: [1], matchFilters: "ALL" }), false);
  assert.equal(matches({ priority: { priority_index: 2 } }, { priority: [2], size: [1], matchFilters: "ANY" }), true);
  assert.equal(matches({ assignees: [{ userId: 7, agentId: "bot" }] }, { assignees: [7] }), false);
  assert.equal(matches({ assignees: [{ userId: 7 }] }, { assignees: [7], assignedToMe: true }), true);
  assert.equal(matches({ assignees: [{ agentId: "bot" }] }, { assigneeAgents: ["bot"] }), true);
});
