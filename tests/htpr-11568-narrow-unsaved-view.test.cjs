const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 42;
const PROJECT_ID = 17;
const settings = {
  board_columns_view: [],
  board_filters: { addedFilters: [] },
  board_sorting_mode: "Manual",
  board_sorting_order: "Ascending",
  board_subtask_setting: "Show",
  board_empty_sections: "Show",
};

function setup({ equal }) {
  const calls = [];
  const record = (name, result) => async (args) => {
    calls.push([name, args]);
    return result;
  };
  const savedView = { id: "view", userId: USER_ID, visibility: "Public", project_view_id: "pv", ...settings };
  const draft = { ...savedView, id: "draft", visibility: "Private" };
  const userView = {
    id: "uv",
    userId: USER_ID,
    project_view_id: "pv",
    appliedViewId: "view",
    appliedView: savedView,
    unsavedViewId: "draft",
    unsavedView: draft,
  };
  const payload = { id: "pv", refreshed: true };
  const database = {
    project: {
      findFirst: async () => ({
        id: PROJECT_ID,
        section: [],
        project_view: { id: "pv", default_view_id: null, default_view: null, user_project_views: [userView] },
      }),
    },
    user_Project_View: { update: record("user-view-update", { id: "uv" }) },
    view: {
      findFirst: async () => savedView,
      update: record("view-update", { id: "draft" }),
      delete: record("view-delete", { id: "draft" }),
    },
  };
  let operation;
  loadModule("src/lib/api/project-writes/views/unsaved-view.ts", {
    "@/lib/api/task-writes/route": {
      taskWriteRoute: (options) => {
        operation = options.operation;
        return async () => undefined;
      },
    },
    "./response": { viewWriteJson: (body, status) => ({ body, status }) },
    "@/lib/auth/sessionUserRecord": { loadSessionUserRecord: async () => ({ id: USER_ID }) },
    "@/lib/prisma": { default: database },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {
      default: async () => {
        calls.push(["payload-read"]);
        return payload;
      },
    },
    "@/utils/controllers/projects/views/boardFilterWriteLock": {
      MissingBoardFilterLabelError: class extends Error {},
      withBoardFilterWriteLock: async (_projectId, _filters, run) => run(database),
    },
    "@/utils/helperFunctions/helperFunctions": { isDeepEqual: () => equal },
    "@/utils/helperFunctions/Views/EmptySectionsHelperFunction": { defaultEmptySections: "Show" },
    "@/utils/helperFunctions/Views/FilterHelperFunctions": { defaultFilterSettings: {} },
    "@/utils/helperFunctions/Views/SubtaskHelperFunction": { defaultSubtaskSettings: "Show" },
  });
  const save = async (extra = {}) => {
    const { log } = console;
    console.log = () => {};
    try {
      return await operation({ projectId: PROJECT_ID, ...settings, ...extra }, { id: USER_ID });
    } finally {
      console.log = log;
    }
  };
  return { calls, payload, save };
}

const names = (calls) => calls.map(([name]) => name);
const userViewUpdate = (calls) => calls.find(([name]) => name === "user-view-update")[1];

test("updating a draft links it and returns only the id", async () => {
  const { calls, payload, save } = setup({ equal: false });
  assert.deepEqual(await save(), { body: payload, status: 200 });
  assert.deepEqual(names(calls), ["view-update", "user-view-update", "payload-read"]);
  assert.deepEqual(userViewUpdate(calls), {
    where: { id: "uv" },
    data: { unsavedViewId: "draft" },
    select: { id: true },
  });
});

test("updating a draft from a base tab also applies that view", async () => {
  const { calls, save } = setup({ equal: false });
  assert.equal((await save({ baseViewId: "view" })).status, 200);
  assert.deepEqual(userViewUpdate(calls), {
    where: { id: "uv" },
    data: { unsavedViewId: "draft", appliedViewId: "view" },
    select: { id: true },
  });
});

test("matching a base tab detaches the draft with an id-only write before deleting it", async () => {
  const { calls, payload, save } = setup({ equal: true });
  assert.deepEqual(await save({ baseViewId: "view" }), { body: payload, status: 200 });
  assert.deepEqual(names(calls), ["user-view-update", "view-delete", "payload-read"]);
  assert.deepEqual(userViewUpdate(calls), {
    where: { id: "uv" },
    data: { unsavedViewId: null, appliedViewId: "view" },
    select: { id: true },
  });
});

test("matching without a base tab deletes the draft without a user view write", async () => {
  const { calls, save } = setup({ equal: true });
  assert.equal((await save()).status, 200);
  assert.deepEqual(names(calls), ["view-delete", "payload-read"]);
});
