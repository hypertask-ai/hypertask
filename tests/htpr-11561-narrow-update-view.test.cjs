const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER = 6;
const narrow = (row, select) =>
  select ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])) : row;

async function updateView(body, { unsavedViewId = null } = {}) {
  const calls = [];
  const record = (name, row) => async (args) => {
    calls.push([name, args]);
    return narrow(row, args.select);
  };
  const view = { id: "view", userId: USER, project_view: { projectId: 15 } };
  const state = { id: "state", appliedViewId: "view", unsavedViewId, project_view: { default_view_id: "default" } };
  const db = {
    view: {
      findFirst: record("access", view),
      update: record("view-write", view),
      updateMany: record("table-write", { count: 2 }),
      delete: record("draft-removed", view),
    },
    project_View: { upsert: record("project-view", { id: "pv" }) },
    user_Project_View: { findFirst: record("state-read", state), upsert: record("state-write", state) },
    view_Last_Used: { upsert: record("last-used", { id: "used", userId: USER, viewId: "view" }) },
  };
  const { POST } = loadModule("src/lib/api/project-writes/views/update-view.ts", {
    "@/lib/api/task-writes/route": {
      taskWriteRoute: (options) => async (request, actor) => options.operation(await request.json(), actor, request),
    },
    "@/lib/prisma": { default: db },
    "@/lib/auth/sessionUserRecord": {},
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": { default: async () => ({ id: "pv" }) },
    "@/utils/controllers/projects/views/boardFilterWriteLock": {
      MissingBoardFilterLabelError: class extends Error {},
      ManagedSmartSplitMutationError: class extends Error {},
      assertViewIsNotManagedSmartSplit: async () => {},
      withBoardFilterWriteLock: async (_id, _filters, run) => run(db),
    },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (value) => value },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": {
      sanitizeBoardLayout: (value) => value ?? null,
      sanitizeTableSort: () => ({ column: null, direction: null }),
    },
  });
  const request = { json: async () => ({ projectId: 15, viewId: "view", view_settings: {}, ...body }) };
  const response = await POST(request, { id: USER });
  return {
    status: response.status,
    body: await response.json(),
    names: calls.map(([name]) => name),
    argsOf: (name) => calls.find(([called]) => called === name)?.[1],
  };
}

test("saving personal empty columns returns only the row id from the write", async () => {
  const result = await updateView({
    updateMode: "personal-empty-sections",
    view_settings: { board_empty_sections: "Show" },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { viewId: "view", board_empty_sections: "Show" });
  assert.deepEqual(result.argsOf("last-used").select, { id: true });
});

test("saving table settings reads the board state in one joined query", async () => {
  const result = await updateView(
    { updateMode: "table-settings", view_settings: { table_sort_stack: [] } },
    { unsavedViewId: "draft" },
  );
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { id: "pv" });
  const read = result.argsOf("state-read");
  assert.equal(read.relationLoadStrategy, "join");
  assert.deepEqual(read.where, { userId: USER, project_view: { projectId: 15 } });
  assert.deepEqual(result.argsOf("table-write").where.id.in, ["view", "draft"]);
});

test("saving a layout returns only the view id from the write", async () => {
  const result = await updateView({ updateMode: "layout", view_settings: { board_layout: "Table" } });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { viewId: "view", board_layout: "Table" });
  const write = result.argsOf("view-write");
  assert.deepEqual(write.select, { id: true });
  assert.equal(write.data.board_layout, "Table");
});

test("a full save narrows its state writes and still removes the draft", async () => {
  const result = await updateView({}, { unsavedViewId: "draft" });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { id: "pv" });
  assert.deepEqual(result.argsOf("last-used").select, { id: true });
  assert.deepEqual(result.argsOf("state-write").select, { unsavedViewId: true });
  assert.deepEqual(result.argsOf("draft-removed"), { where: { id: "draft" } });
});

test("a full save without a draft removes nothing", async () => {
  const result = await updateView({});
  assert.equal(result.status, 200);
  assert.equal(result.names.includes("draft-removed"), false);
});
