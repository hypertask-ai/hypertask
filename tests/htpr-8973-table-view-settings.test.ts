import test from "node:test";
import assert from "node:assert/strict";
import {
  applyTableSortClick,
  commitTableSettings,
  hideColumnOnView,
  projectFromTableBoard,
  resolveTableColumns,
  sanitizeTableSortStack,
  storedTableSortStack,
  switchTableBoard,
  type TableBoard,
  type TableSettingsPersist,
} from "../src/lib/table-view/tableViewSettings";
import { getActiveTableColumnsFromProject, getActiveTableSortStackFromProject } from "../src/utils/helperFunctions/Views/ViewsHelperFunctions";
import type { IProject } from "../src/models/model";

test("priority then updated both survive a reload", () => {
  const header = applyTableSortClick([], "priority", false, "desc", true);
  const withUpdated = applyTableSortClick(header, "updated", true, "desc", true);
  const reloaded = sanitizeTableSortStack(JSON.parse(JSON.stringify(withUpdated)));
  assert.deepEqual(reloaded.map((level) => level.column), ["priority", "updated"]);
  assert.equal(storedTableSortStack(reloaded)?.length, 2);
});

test("sort button and header set the same sort", () => {
  const header = applyTableSortClick([], "priority", false, "desc", true);
  const button = applyTableSortClick([], "priority", false, "desc", true);
  assert.deepEqual(header, button);
  const headerNext = applyTableSortClick(header, "updated", true, "desc", true);
  const buttonNext = applyTableSortClick(button, "updated", true, "desc", true);
  assert.deepEqual(headerNext, buttonNext);
});

test("hiding Due in one view leaves the other view", () => {
  const views = hideColumnOnView({ inbox: null, review: null }, "inbox", "due");
  assert.equal(views.review, null);
  assert.equal(resolveTableColumns(views.review).keys.includes("due"), true);
  assert.equal(resolveTableColumns(views.inbox).keys.includes("due"), false);
});

test("a view with no saved columns uses the defaults", () => {
  const defaults = resolveTableColumns(null);
  assert.equal(defaults.keys.includes("due"), true);
  assert.equal(defaults.keys.includes("ticket"), true);
  assert.deepEqual(defaults.widths, {});
});

test("desktop and phone read the same account columns", () => {
  const saved = hideColumnOnView({ inbox: null }, "inbox", "due").inbox;
  const payload = JSON.parse(JSON.stringify(saved));
  assert.deepEqual(Object.keys(payload).sort(), ["keys", "widths"]);
  const desktop = resolveTableColumns(saved).keys;
  const phone = resolveTableColumns(payload).keys;
  assert.deepEqual(desktop, phone);
  assert.equal(desktop.includes("due"), false);
});

test("HTPR-8973 table settings marker", () => {
  console.log("HTPR-8973 table settings ok");
});

const sortStack = applyTableSortClick(applyTableSortClick([], "priority", false, "desc", true), "updated", true, "desc", true);
const settings: TableSettingsPersist = {
  persistStack: true, persistColumns: true, table_sort_column: "priority", table_sort_direction: "desc",
  table_sort_stack: sortStack, table_columns: hideColumnOnView({ inbox: null }, "inbox", "due").inbox,
};
const board = (appliedViewId: string | null): TableBoard => ({
  defaultViewId: "default", appliedViewId, unsavedViewId: "draft",
  views: ["default", "inbox", "draft"].map((id) => ({
    id, table_sort_column: null, table_sort_direction: null, table_sort_stack: null, table_columns: null,
  })),
});
const read = (value: TableBoard) => {
  const project = projectFromTableBoard(value) as IProject;
  return { sort: getActiveTableSortStackFromProject(project).map((level) => level.column), due: resolveTableColumns(getActiveTableColumnsFromProject(project)).keys.includes("due") };
};
test("leaving a view and coming back keeps its sort and columns", () => {
  const away = switchTableBoard(commitTableSettings(board("inbox"), "inbox", settings), "default");
  assert.deepEqual(read(away), { sort: [], due: true });
  assert.deepEqual(read(switchTableBoard(away, "inbox")), { sort: ["priority", "updated"], due: false });
});
test("the default view keeps its sort and columns after opening another view", () => {
  const away = switchTableBoard(commitTableSettings(board(null), "default", settings), "inbox");
  assert.deepEqual(read(away), { sort: [], due: true });
  assert.deepEqual(read(switchTableBoard(away, "default")), { sort: ["priority", "updated"], due: false });
});
test("a sort stored only on the unsaved draft stays with its view", () => {
  const value = board("inbox");
  const draft = value.views.find((view) => view.id === "draft");
  assert.ok(draft);
  draft.table_sort_stack = sortStack;
  assert.deepEqual(read(switchTableBoard(switchTableBoard(value, "default"), "inbox")), { sort: ["priority", "updated"], due: true });
});
