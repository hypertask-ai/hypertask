const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { reconcileTasks, reconcileSections } = loadModule("src/hooks/MultiPages/updateTaskInBoardsHelpers.ts");

test("task reconciliation preserves unchanged references and applies edits, order and removal", () => {
  const first = { id: 1, title: "First" }, second = { id: 2, title: "Second" };
  const previous = [first, second];
  assert.equal(reconcileTasks(previous, [{ ...first }, { ...second }]), previous);
  const edited = { ...first, title: "Edited" };
  const next = reconcileTasks(previous, [{ ...second }, edited]);
  assert.deepEqual(next, [second, edited]);
  assert.equal(next[0], second);
  assert.equal(next[1], edited);
  assert.deepEqual(reconcileTasks(previous, [second]), [second]);
  assert.deepEqual(reconcileTasks(undefined, null), []);
});

test("section reconciliation reuses unchanged rows and updates metadata and items immutably", () => {
  const task = { id: 1, title: "Task" };
  const section = { sectionId: 10, section_title: "Todo", items: [task] };
  const fallback = { id: 20, items: [] };
  const previous = [section, fallback];
  assert.equal(reconcileSections(previous, [{ ...section, items: [{ ...task }] }, { ...fallback }]), previous);
  const renamed = { ...section, section_title: "Doing", items: [{ ...task }] };
  const next = reconcileSections(previous, [{ ...fallback }, renamed]);
  assert.equal(next[0], fallback);
  assert.equal(next[1].section_title, "Doing");
  assert.equal(next[1].items, section.items);
  const added = { sectionId: 30, items: [] };
  const changed = reconcileSections(previous, [{ ...section, items: [] }, added]);
  assert.deepEqual(changed, [{ ...section, items: [] }, added]);
  assert.equal(changed[1], added);
  assert.deepEqual(section.items, [task]);
  assert.deepEqual(reconcileSections(null, undefined), []);
});
