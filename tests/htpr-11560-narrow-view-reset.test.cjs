const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 7;
const PROJECT_ID = 15;
const PROJECT_VIEW_ID = "project-view-1";
const KEY = { userId: USER_ID, project_view_id: PROJECT_VIEW_ID };

function setup({ unsavedViewId = null, accessible = true } = {}) {
  const calls = [];
  const record = (name, result) => async (args) => {
    calls.push([name, args]);
    return result;
  };
  const tx = {
    project: { findFirst: async () => (accessible ? { id: PROJECT_ID } : null) },
    project_View: { upsert: record("project-view-upsert", { id: PROJECT_VIEW_ID }) },
    user_Project_View: {
      upsert: record("user-view-upsert", { id: "user-view-1" }),
      update: record("user-view-update", { id: "user-view-1" }),
    },
    $queryRaw: async () => [{ unsavedViewId }],
    view_Last_Used: { deleteMany: record("last-used-delete", { count: 1 }) },
    view: { deleteMany: record("view-delete", { count: 1 }) },
  };
  const database = { $transaction: async (run) => run(tx) };
  const controller = loadModule("src/lib/api/project-writes/views/reset-to-default.ts", {
    "@/lib/api/task-writes/route": { taskWriteRoute: () => async () => undefined },
    "./response": { viewWriteJson: () => undefined },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/lib/prisma": { default: database },
    "@/lib/realtime/server": { broadcastBoardChange: () => undefined },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": { default: async () => null },
  });
  return { calls, controller, database };
}

const expectedWrites = (data) => [
  ["project-view-upsert", {
    where: { projectId: PROJECT_ID },
    create: { projectId: PROJECT_ID },
    update: {},
    select: { id: true },
  }],
  ["user-view-upsert", {
    where: { user_project: KEY },
    create: { ...KEY, appliedViewId: null, unsavedViewId: null },
    update: {},
    select: { id: true },
  }],
  ["user-view-update", {
    where: { user_project: KEY },
    data,
    select: { id: true },
  }],
];

test("resetting the current view returns only ids from every write", async () => {
  const { calls, controller, database } = setup();
  await controller.runSerializableViewReset(PROJECT_ID, USER_ID, "ResetCurrent", database);
  assert.deepEqual(calls, expectedWrites({ unsavedViewId: null }));
});

test("resetting to default clears the applied view and still removes the unsaved view", async () => {
  const { calls, controller, database } = setup({ unsavedViewId: "unsaved-1" });
  await controller.runSerializableViewReset(PROJECT_ID, USER_ID, "ResetToDefault", database);
  assert.deepEqual(calls, [
    ...expectedWrites({ unsavedViewId: null, appliedViewId: null }),
    ["last-used-delete", { where: { viewId: "unsaved-1" } }],
    ["view-delete", { where: { id: "unsaved-1", userId: USER_ID, project_view_id: PROJECT_VIEW_ID } }],
  ]);
});

test("a user without board access triggers no writes", async () => {
  const { calls, controller, database } = setup({ accessible: false });
  await assert.rejects(controller.runSerializableViewReset(PROJECT_ID, USER_ID, "ResetCurrent", database));
  assert.deepEqual(calls, []);
});
