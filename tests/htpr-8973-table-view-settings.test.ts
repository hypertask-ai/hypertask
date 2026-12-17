const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const jiti = require("jiti")(__filename, {
  interopDefault: true,
  alias: { "@": path.join(root, "src") },
});
const {
  applyTableSortClick,
  commitTableSettings,
  hideColumnOnView,
  mergeTableViewSettingsResponse,
  projectFromTableBoard,
  resolveTableColumns,
  sanitizeTableSortStack,
  storedTableSortStack,
  switchTableBoard,
} = jiti(path.join(root, "src/lib/table-view/tableViewSettings.ts"));
const {
  getActiveTableColumnsFromProject,
  getActiveTableSortStackFromProject,
} = jiti(path.join(root, "src/utils/helperFunctions/Views/ViewsHelperFunctions.ts"));

test("priority then updated both survive a reload", () => {
  const header = applyTableSortClick([], "priority", false, "desc", true);
  const withUpdated = applyTableSortClick(header, "updated", true, "desc", true);
  const reloaded = sanitizeTableSortStack(JSON.parse(JSON.stringify(withUpdated)));
  assert.deepEqual(reloaded.map((level: { column: string }) => level.column), ["priority", "updated"]);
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

const sortStack = applyTableSortClick(applyTableSortClick([], "priority", false, "desc", true), "updated", true, "desc", true);
const settings = {
  persistStack: true, persistColumns: true, table_sort_column: "priority", table_sort_direction: "desc",
  table_sort_stack: sortStack, table_columns: hideColumnOnView({ inbox: null }, "inbox", "due").inbox,
};
const board = (appliedViewId: string | null) => ({
  defaultViewId: "default", appliedViewId, unsavedViewId: "draft",
  views: ["default", "inbox", "draft"].map((id) => ({
    id, table_sort_column: null, table_sort_direction: null, table_sort_stack: null, table_columns: null,
  })),
});
const read = (value: unknown) => {
  const project = projectFromTableBoard(value);
  return { sort: getActiveTableSortStackFromProject(project).map((level: { column: string }) => level.column), due: resolveTableColumns(getActiveTableColumnsFromProject(project)).keys.includes("due") };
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

const transientBoardFilters = { matchFilters: "ANY", addedFilters: [{ type: "Labels", searchPayload: [{ id: "red" }] }] };
const savedColumns = hideColumnOnView({ inbox: null }, "inbox", "due").inbox;
const transientFixture = (serverTableView: Record<string, unknown>) => {
  const viewA = { id: "view-a", slug: "view-a", userId: 6, visibility: "Private", board_filters: { matchFilters: "ALL", addedFilters: [] }, table_group_by: null };
  const viewB = { id: "view-b", slug: "view-b", userId: 6, visibility: "Private", board_filters: { matchFilters: "ALL", addedFilters: [] } };
  const current = {
    id: "project-view",
    default_view_id: "default",
    default_view: { id: "default", slug: null },
    allViews: [viewA, viewB],
    user_project_views: [{
      id: "user-project-view",
      appliedViewId: viewA.id,
      appliedView: viewA,
      unsavedViewId: "tab-unsaved:view-a",
      unsavedView: {
        ...viewA,
        id: "tab-unsaved:view-a",
        board_filters: transientBoardFilters,
        table_group_by: "tag:red",
      },
    }],
  };
  const server = {
    id: "project-view",
    default_view_id: "default",
    default_view: { id: "default", slug: null },
    allViews: [{ ...viewA, ...serverTableView }, viewB],
    user_project_views: [{
      id: "user-project-view",
      appliedViewId: viewB.id,
      appliedView: viewB,
      unsavedViewId: null,
      unsavedView: null,
    }],
  };
  return { current, server };
};

test("a table sort save keeps the tab transient filters and grouping", () => {
  const { current, server } = transientFixture({
    table_sort_column: "priority",
    table_sort_direction: "desc",
    table_sort_stack: sortStack,
  });
  const merged = mergeTableViewSettingsResponse(current, server);
  const row = merged.user_project_views[0];
  const overlay = row.unsavedView;
  assert.equal(row.unsavedViewId, "tab-unsaved:view-a");
  assert.equal(row.appliedView.id, "view-a");
  assert.deepEqual(overlay.board_filters, transientBoardFilters);
  assert.equal(overlay.table_group_by, "tag:red");
  assert.equal(overlay.table_sort_column, "priority");
  assert.equal(overlay.table_sort_direction, "desc");
  assert.deepEqual(overlay.table_sort_stack, sortStack);
  assert.equal(merged.user_project_views[0].appliedViewId, "view-a");
});

test("a table columns save keeps the tab transient filters and grouping", () => {
  const { current, server } = transientFixture({ table_columns: savedColumns });
  const merged = mergeTableViewSettingsResponse(current, server);
  const overlay = merged.user_project_views[0].unsavedView;
  assert.deepEqual(overlay.board_filters, transientBoardFilters);
  assert.equal(overlay.table_group_by, "tag:red");
  assert.deepEqual(overlay.table_columns, savedColumns);
  assert.equal(merged.user_project_views[0].unsavedViewId, "tab-unsaved:view-a");
});
