const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture } = require("./helpers/htpr-7166-fixture.cjs");

const setup = (options, arrange = () => {}) => {
  const h = fixture(options);
  h.mocks["@/lib/savedViews/boardDefaultSubtasks"] = { boardDefaultShowsSubtasks: async () => true };
  arrange(h);
  const { POST } = h.load("src/lib/api/project-writes/views/unsaved-view.ts");
  const save = (extra = {}) => POST(h.request({
    projectId: 17,
    board_columns_view: [],
    board_filters: { addedFilters: [] },
    ...extra,
  }));
  const wrote = (name) => h.writes.filter(([key]) => key === name).map(([, query]) => query);
  const read = (name) => h.queries.filter(([key]) => key === name).map(([, query]) => query);
  return { h, save, wrote, read };
};

test("the board read supplies the view state without an upsert or a second state read", async () => {
  const { save, wrote, read } = setup({ owner: true, unsaved: true });
  assert.equal((await save()).status, 200);
  assert.deepEqual(wrote("container-upsert"), []);
  assert.deepEqual(read("state"), []);
  assert.equal(read("project").length, 1);
  assert.equal(wrote("view-update")[0].where.id, "draft");
  assert.equal(wrote("state-update")[0].where.id, "uv");
});

test("another person's view state is never reused", async () => {
  const { save, wrote, read } = setup({ owner: true, unsaved: true }, (h) => {
    h.pv.user_project_views = [{ ...h.uv, id: "foreign", userId: 99 }];
  });
  assert.equal((await save()).status, 200);
  assert.deepEqual(read("state"), []);
  assert.deepEqual(wrote("state-create"), [{ data: { userId: 42, project_view_id: "pv" } }]);
  assert.deepEqual(wrote("view-update"), []);
});

test("a base view is still looked up inside the joined board view", async () => {
  const { save, wrote, read } = setup({ owner: true });
  assert.equal((await save({ baseViewId: "view" })).status, 200);
  assert.deepEqual(read("view")[0].where, { id: "view", project_view_id: "pv" });
  assert.equal(wrote("state-update")[0].data.appliedViewId, "view");
  assert.deepEqual(wrote("container-upsert"), []);
});

test("a board without a view container falls back to the upsert and state read", async () => {
  const { save, wrote, read } = setup({ owner: true, unsaved: true }, (h) => {
    h.board.project_view = null;
  });
  assert.equal((await save()).status, 200);
  assert.deepEqual(wrote("container-upsert").map(({ where }) => where), [{ projectId: 17 }]);
  assert.deepEqual(read("state").map(({ where }) => where), [
    { user_project: { userId: 42, project_view_id: "pv" } },
  ]);
  assert.equal(wrote("view-update")[0].where.id, "draft");
});

test("a board the person cannot access still returns 403 without writing", async () => {
  const { h, save, read } = setup({});
  assert.equal((await save()).status, 403);
  assert.deepEqual(h.writes, []);
  assert.deepEqual(read("state"), []);
});
