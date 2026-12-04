const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { root } = require("./helpers/loadModule.cjs");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("each board section keeps its count and gains the overdue number", () => {
  const view = read("src/app/my-tasks/MyTasks.tsx");
  assert.match(view, /const splitIndex = 0;/);
  assert.match(view, /visibleSections\.map\(\(section\) => countMyTasksOverdue\(section\.items, new Date\(\)\)\)/);
  assert.match(view, /myTasksSectionOverdueCounts=\{sectionOverdueCounts\}/);
  const table = read("src/components/PageComponents/Kanban/TableView/TableView.tsx");
  assert.match(table, /length: rawItems\.length, hasUnseen: false, overdueCount: myTasksSectionOverdueCounts\?\.\[sectionIndex\] \?\? 0/);
});

test("the dropped board tab row stays out of production", () => {
  const view = read("src/app/my-tasks/MyTasks.tsx");
  assert.doesNotMatch(view, /data-testid="my-tasks-splits-/);
});
