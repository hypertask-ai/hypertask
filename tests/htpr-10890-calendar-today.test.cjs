const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createJiti } = require("jiti");

const root = path.join(__dirname, "..");
const jiti = createJiti(__filename, {
  interopDefault: true,
  moduleCache: false,
  alias: { "@": path.join(root, "src") },
});
const { getVisibleWeekDays } = jiti(
  path.join(root, "src/utils/helperFunctions/calendar.functions.ts"),
);

const saturday = new Date(2026, 11, 26, 15, 30);
const sunday = new Date(2026, 11, 27, 9);
const wednesday = new Date(2026, 11, 23, 9);
const nextWeek = new Date(2027, 0, 2);
const hidden = { weekStartsOn: "monday", showWeekends: false };
const dates = (days) => days.map((day) => day.getDate());

test("a phone opened on a weekend shows today even when weekends are hidden", () => {
  assert.deepEqual(dates(getVisibleWeekDays(saturday, hidden, true, saturday)), [21, 22, 23, 24, 25, 26, 27]);
  assert.deepEqual(dates(getVisibleWeekDays(sunday, hidden, true, sunday)), [21, 22, 23, 24, 25, 26, 27]);
  assert.deepEqual(
    dates(getVisibleWeekDays(sunday, { ...hidden, weekStartsOn: "sunday" }, true, sunday)),
    [27, 28, 29, 30, 31, 1, 2],
  );
});

test("other weeks and weekdays still hide weekends on a phone", () => {
  assert.deepEqual(dates(getVisibleWeekDays(nextWeek, hidden, true, saturday)), [28, 29, 30, 31, 1]);
  assert.deepEqual(dates(getVisibleWeekDays(wednesday, hidden, true, wednesday)), [21, 22, 23, 24, 25]);
});

test("desktop keeps hiding weekends, and the show weekends setting still wins", () => {
  assert.deepEqual(dates(getVisibleWeekDays(saturday, hidden, false, saturday)), [21, 22, 23, 24, 25]);
  assert.deepEqual(
    dates(getVisibleWeekDays(nextWeek, { ...hidden, showWeekends: true }, false, saturday)),
    [28, 29, 30, 31, 1, 2, 3],
  );
});
