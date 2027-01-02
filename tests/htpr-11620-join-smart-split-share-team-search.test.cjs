const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const PROJECT_ID = 15;
const USER_ID = 7;
const VIEW_ID = "pair";

function recordRead(result) {
  const queries = [];
  return {
    queries,
    read: async (args) => {
      queries.push(args);
      return result;
    },
  };
}

function smartSplitRoute(tx) {
  return loadModule("src/lib/api/project-writes/views/smart-split.ts", {
    "@/lib/api/task-writes/route": {
      taskWriteRoute: ({ operation }) => (request, session) => operation(request.body, session),
    },
    "./response": { viewWriteJson: (body, status) => ({ body, status }) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@prisma/client": { Prisma: { JsonNull: null } },
    "@/lib/ai/labelClassifier": { scheduleBackfillAiLabel: () => {} },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: PROJECT_ID }) },
      $transaction: async (operation) => operation(tx),
    } },
    "@/lib/table-view/tableGroupByTag": { sanitizeTableGrouping: () => null },
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (value) => value },
    "@/utils/controllers/projects/views/boardFilterWriteLock": { acquireBoardFilterWriteLock: async () => {} },
  });
}

test("creating a smart split joins the board's default view settings", async () => {
  const projectView = recordRead({ id: "project-view", default_view: { board_sorting_mode: "Manual" } });
  const route = smartSplitRoute({
    project_View: { findUnique: projectView.read },
    label: { findFirst: async () => null, create: async ({ data }) => data },
    view: {
      findFirst: async () => null,
      findMany: async () => [],
      create: async ({ data }) => data,
    },
  });
  const response = await route.POST(
    { body: { projectId: PROJECT_ID, name: "Needs Design", prompt: "Design work" } },
    { userId: USER_ID },
  );
  assert.equal(response.status, 201);
  assert.equal(response.body.view.board_sorting_mode, "Manual");
  assert.equal(projectView.queries.length, 1);
  assert.equal(projectView.queries[0].relationLoadStrategy, "join");
  assert.deepEqual(projectView.queries[0].where, { projectId: PROJECT_ID });
});

test("deleting a smart split joins the board default and still protects it", async () => {
  const view = recordRead({
    id: VIEW_ID,
    board_filters: null,
    project_view_id: "project-view",
    project_view: { default_view_id: VIEW_ID, default_view_order: null },
  });
  const route = smartSplitRoute({ view: { findFirst: view.read } });
  const response = await route.DELETE(
    { body: { projectId: PROJECT_ID, viewId: VIEW_ID } },
    { userId: USER_ID },
  );
  assert.equal(response.status, 409);
  assert.equal(view.queries.length, 1);
  assert.equal(view.queries[0].relationLoadStrategy, "join");
  assert.equal(view.queries[0].where.id, VIEW_ID);
});

test("opening a share link joins the shared ticket", async () => {
  const share = recordRead({
    id: "share-1",
    shareType: "Anyone",
    expired: false,
    expiredAt: null,
    task: { projectId: PROJECT_ID, uniqueIndex: 42, status: "Normal" },
  });
  const { POST } = loadModule("src/app/api/share/getSharedTask/route.ts", {
    "@/lib/prisma": { default: { taskSharing: { findUnique: share.read } } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/utils/controllers/tasks/getSharedTask": {
      isShareLinkLive: () => true,
      checkIfBoardMember: async () => 200,
    },
  });
  const response = await POST(
    new Request("https://example.invalid/api/share/getSharedTask?shareId=share-1", { method: "POST" }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    taskShared: { id: "share-1", shareType: "Anyone", projectId: PROJECT_ID, task: { uniqueIndex: 42 } },
  });
  assert.equal(share.queries.length, 1);
  assert.equal(share.queries[0].relationLoadStrategy, "join");
  assert.deepEqual(share.queries[0].where, { id: "share-1" });
});

test("renaming a team joins the owner account", async () => {
  const team = recordRead({ googleAccount: { userId: USER_ID } });
  const { POST } = loadModule("src/app/api/teams/changeTeamName/route.ts", {
    "@/lib/api/task-writes/appRoute": {
      appTaskWriteHandlers: (routes) => ({
        POST: async (request, session) => (await routes.POST())(request, session),
      }),
    },
    "@/lib/prisma": { default: {
      team: { findUnique: team.read, updateMany: async () => ({ count: 1 }) },
    } },
  });
  const response = await POST(
    { json: async () => ({ teamId: "team-1", updatedTitle: "Renamed" }) },
    { userId: USER_ID },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(team.queries, [{
    relationLoadStrategy: "join",
    where: { id: "team-1" },
    select: { googleAccount: { select: { userId: true } } },
  }]);
});

test("searching users joins their trial settings", async (t) => {
  const previousPassword = process.env.ADMIN_USER_RESET_PW;
  process.env.ADMIN_USER_RESET_PW = "test-password";
  t.after(() => {
    if (previousPassword === undefined) delete process.env.ADMIN_USER_RESET_PW;
    else process.env.ADMIN_USER_RESET_PW = previousPassword;
  });
  const match = { id: 1, email: "ada@example.invalid", displayName: "Ada", UserSetting: { trialStatus: "Active" } };
  const users = recordRead([match]);
  const { GET } = loadModule("src/app/api/users/search/route.ts", {
    "@/lib/prisma": { default: { user: { findMany: users.read } } },
  });
  const response = await GET({
    headers: new Headers({ "x-admin-password": "test-password" }),
    nextUrl: new URL("https://example.invalid/api/users/search?q=ada&limit=5"),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, users: [match], count: 1 });
  assert.equal(users.queries.length, 1);
  assert.equal(users.queries[0].relationLoadStrategy, "join");
  assert.equal(users.queries[0].take, 5);
});
