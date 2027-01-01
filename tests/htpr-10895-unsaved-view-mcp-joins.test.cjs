const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { fixture } = require("./helpers/htpr-7166-fixture.cjs");

function gate(expected) {
  let count = 0;
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  return async () => {
    if (++count >= expected) release();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("reads ran sequentially")), 1000);
    });
    try {
      await Promise.race([ready, timeout]);
    } finally {
      clearTimeout(timer);
    }
  };
}

const currentUser = { id: 6, displayName: "Owner" };

function effectsHarness(updatedByUserIds) {
  const overlap = gate(2);
  const calls = { estimate: [], comment: [], taskRead: [], taskUpdate: [] };
  const prisma = {
    estimate: { create: async (args) => {
      calls.estimate.push(args);
      return { id: 9, ...args.data, addedByAgent: null };
    } },
    comment: { create: async (args) => {
      calls.comment.push(args);
      await overlap();
      return { id: 77 };
    } },
    task: {
      findUnique: async (args) => {
        calls.taskRead.push(args);
        await overlap();
        return { updatedByUserIds };
      },
      update: async (args) => { calls.taskUpdate.push(args); },
    },
  };
  const effects = loadModule("src/lib/api/task-writes/create-global-effects.ts", {
    "@/lib/prisma": { default: prisma },
    "@prisma/client": { Prisma: {} },
    "@vercel/functions": { waitUntil: () => {} },
    "@/utils/controllers/activities/createAssignedActivity": { assignmentActivityUserSelect: { id: true } },
  });
  return { effects, calls };
}

for (const [name, updatedByUserIds, expectedUpdates] of [
  ["records a new updater", [], [{ where: { id: 41 }, data: { updatedByUserIds: { push: 6 } }, select: { id: true } }]],
  ["keeps an updater already recorded", [6], []],
]) {
  test(`estimate activity joins its agent, overlaps the comment write and task read, and ${name}`, async () => {
    const { effects, calls } = effectsHarness(updatedByUserIds);
    const result = await effects.createEstimateAndActivity(
      { id: 41, sectionId: 9, projectId: 15 },
      currentUser,
      { estimate_index: 1, estimate_value: "M" },
    );
    assert.equal(result.commentId, 77);
    assert.equal(calls.estimate.length, 1);
    assert.equal(calls.estimate[0].relationLoadStrategy, "join");
    assert.equal(calls.comment.length, 1);
    assert.equal(calls.comment[0].data.activity.type, "TaskEstimate");
    assert.deepEqual(calls.taskRead, [{ where: { id: 41 }, select: { updatedByUserIds: true } }]);
    assert.deepEqual(calls.taskUpdate, expectedUpdates);
  });
}

test("assignee persistence joins its relations and still clears the follower", async () => {
  const { effects } = effectsHarness([]);
  const created = [];
  const cleared = [];
  const assign = await effects.persistAssignee({
    assignees: { create: async (args) => { created.push(args); return { id: 3 }; } },
    follower: { deleteMany: async (args) => { cleared.push(args); } },
  }, currentUser, 41, { userId: 8 });
  assert.deepEqual(assign, { id: 3 });
  assert.equal(created.length, 1);
  assert.equal(created[0].relationLoadStrategy, "join");
  assert.deepEqual(cleared, [{ where: { userId: 8, taskId: 41 } }]);
});

function unsavedViewHarness(options) {
  const h = fixture({ owner: true, ...options });
  h.board.project_view = null;
  const overlap = gate(3);
  const started = new Set();
  const enter = async (name) => {
    if (started.has(name)) return;
    started.add(name);
    await overlap();
  };
  const readState = h.prisma.user_Project_View.findUnique;
  h.prisma.user_Project_View.findUnique = async (query) => {
    const result = await readState(query);
    await enter("state");
    return result;
  };
  const readView = h.prisma.view.findFirst;
  h.prisma.view.findFirst = async (query) => {
    const result = await readView(query);
    await enter("base");
    return result;
  };
  h.mocks["@/lib/savedViews/boardDefaultSubtasks"] = {
    boardDefaultShowsSubtasks: async () => {
      await enter("default");
      return true;
    },
  };
  const { POST } = h.load("src/lib/api/project-writes/views/unsaved-view.ts");
  const save = (baseViewId) => POST(h.request({
    projectId: 17,
    board_columns_view: [],
    board_filters: { addedFilters: [] },
    baseViewId,
  }));
  return { h, started, save };
}

for (const [unsaved, viewWrite, stateStrategy] of [[false, "view-create", "join"], [true, "view-update", undefined]]) {
  test(`unsaved view overlaps its lookups and joins relations through ${viewWrite}`, async () => {
    const { h, started, save } = unsavedViewHarness({ unsaved });
    const response = await save("view");
    assert.equal(response.status, 200);
    assert.deepEqual([...started].sort(), ["base", "default", "state"]);
    const query = (rows, name) => rows.find(([key]) => key === name)?.[1];
    assert.equal(query(h.queries, "project").relationLoadStrategy, "join");
    assert.equal(query(h.queries, "state").relationLoadStrategy, "join");
    assert.deepEqual(query(h.queries, "view").where, { id: "view", project_view_id: "pv" });
    assert.equal(query(h.writes, "container-upsert").relationLoadStrategy, "join");
    assert.ok(query(h.writes, viewWrite));
    const stateUpdate = query(h.writes, "state-update");
    assert.equal(stateUpdate.relationLoadStrategy, stateStrategy);
    assert.equal(stateUpdate.data.appliedViewId, "view");
  });
}

test("unsaved view still refuses a base view outside the board without writing a draft", async () => {
  const { h, save } = unsavedViewHarness({});
  const response = await save("missing");
  assert.equal(response.status, 403);
  assert.deepEqual(h.writes.map(([name]) => name), ["container-upsert"]);
});
