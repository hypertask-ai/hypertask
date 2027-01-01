const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const PROJECT_ID = 15;
const USER_ID = 7;
const VIEW_ID = "pair";

function setup({ userOrders = [], defaultOrder = null, canWrite = true } = {}) {
  const narrowed = [];
  const broadcasts = [];
  const backfills = [];
  const pairedView = {
    id: VIEW_ID,
    slug: "smart",
    project_view_id: "project-view",
    board_filters: {
      matchFilters: "ALL",
      addedFilters: [{ type: "Labels", match: "ANY", searchPayload: [{ id: VIEW_ID, value: "Smart" }] }],
    },
    project_view: { default_view_id: "keep", default_view_order: defaultOrder },
  };
  const recordUpdate = (table) => async (args) => {
    narrowed.push([table, args]);
    return { id: args.where.id };
  };
  const ignore = async () => ({ count: 1 });
  const tx = {
    label: {
      findMany: async () => [{ id: VIEW_ID, value: "Smart", ai_prompt: "Old prompt", projectId: PROJECT_ID }],
      update: recordUpdate("label"),
      delete: ignore,
    },
    view: { findFirst: async () => pairedView, findMany: async () => [], delete: ignore },
    user_Project_View: {
      updateMany: ignore,
      findMany: async () => userOrders,
      update: recordUpdate("user_Project_View"),
    },
    project_View: { update: recordUpdate("project_View") },
    view_Last_Used: { deleteMany: ignore },
    taskLabel: { deleteMany: ignore },
  };
  const route = loadModule("src/lib/api/project-writes/views/smart-split.ts", {
    "@/lib/api/task-writes/route": {
      taskWriteRoute: ({ operation }) => (request, session) => operation(request.body, session),
    },
    "./response": { viewWriteJson: (body, status) => ({ body, status }) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@prisma/client": { Prisma: { JsonNull: null } },
    "@/lib/ai/labelClassifier": { scheduleBackfillAiLabel: (id) => backfills.push(id) },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => (canWrite ? { id: PROJECT_ID } : null) },
      $transaction: async (operation) => operation(tx),
    } },
    "@/lib/table-view/tableGroupByTag": { sanitizeTableGrouping: () => null },
    "@/lib/realtime/server": { broadcastBoardChange: (id) => broadcasts.push(id) },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (value) => value },
    "@/utils/controllers/projects/views/boardFilterWriteLock": { acquireBoardFilterWriteLock: async () => {} },
  });
  const send = (method, fields = {}) => route[method](
    { body: { projectId: PROJECT_ID, viewId: VIEW_ID, ...fields } },
    { userId: USER_ID },
  );
  return { send, narrowed, broadcasts, backfills };
}

test("editing a prompt returns only the tag id and keeps the saved slug", async () => {
  const { send, narrowed, broadcasts, backfills } = setup();
  const response = await send("PATCH", { name: "Smart", prompt: "New prompt" });
  assert.deepEqual(response, { status: 200, body: { success: true, slug: "smart" } });
  assert.deepEqual(narrowed, [["label", {
    where: { id: VIEW_ID },
    data: { value: "Smart", ai_prompt: "New prompt" },
    select: { id: true },
  }]]);
  assert.deepEqual(backfills, [VIEW_ID]);
  assert.deepEqual(broadcasts, [PROJECT_ID]);
});

test("deleting a split returns only ids from the member and board order writes", async () => {
  const { send, narrowed } = setup({
    userOrders: [{ id: "member", view_order: [VIEW_ID, "keep"] }, { id: "other", view_order: ["keep"] }],
    defaultOrder: ["keep", VIEW_ID],
  });
  const response = await send("DELETE");
  assert.deepEqual(response, { status: 200, body: { success: true } });
  assert.deepEqual(narrowed, [
    ["user_Project_View", { where: { id: "member" }, data: { view_order: ["keep"] }, select: { id: true } }],
    ["project_View", {
      where: { id: "project-view" },
      data: { default_view_order: ["keep"] },
      select: { id: true },
    }],
  ]);
});

test("deleting a split absent from every saved order skips the order writes", async () => {
  const { send, narrowed } = setup({
    userOrders: [{ id: "member", view_order: ["keep"] }],
    defaultOrder: ["keep"],
  });
  assert.equal((await send("DELETE")).status, 200);
  assert.deepEqual(narrowed, []);
});

test("a user without board access triggers no writes", async () => {
  const { send, narrowed, broadcasts } = setup({ canWrite: false });
  assert.equal((await send("PATCH", { name: "Smart", prompt: "New prompt" })).status, 403);
  assert.equal((await send("DELETE")).status, 403);
  assert.deepEqual(narrowed, []);
  assert.deepEqual(broadcasts, []);
});
