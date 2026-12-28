const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const NOW = new Date("2026-12-27T10:00:00.000Z");

function recordingRead(result) {
  const queries = [];
  return {
    queries,
    read: async (query) => {
      queries.push(query);
      return result;
    },
  };
}

function assertJoinedOnce(queries) {
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
}

function viewServicesFixture() {
  const { queries, read } = recordingRead({
    id: "view-1",
    title: "Sprint",
    userId: 6,
    visibility: "Public",
    board_filters: {},
    board_sorting_mode: "Manual",
    project_view: { id: "project-view-1", projectId: 15, default_view_id: "view-default" },
  });
  const prisma = {
    $transaction: async (operation) => operation(prisma),
    view: {
      findUnique: read,
      update: async ({ data }) => ({ id: "view-1", title: "Sprint", slug: null, visibility: "Public", ...data }),
      deleteMany: async () => ({ count: 1 }),
    },
    user_Project_View: {
      upsert: async () => ({ unsavedViewId: null }),
      updateMany: async () => ({ count: 0 }),
    },
    view_Last_Used: {
      upsert: async () => ({}),
      deleteMany: async () => ({ count: 0 }),
    },
  };
  const services = loadModule("src/lib/mcp/views/services.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({ project: { id: 15 }, error: null }) },
    "@/lib/realtime/server": { broadcastBoardChange: () => undefined },
    "@/utils/controllers/projects/getAllIncludes": { savedViewBoardAccessWhere: () => ({}) },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/controllers/projects/views/boardFilterWriteLock": {
      acquireBoardFilterWriteLock: async () => undefined,
      assertViewIsNotManagedSmartSplit: async () => undefined,
    },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (value) => value },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": {},
    "@/models/Views/model": {},
  });
  return { queries, services };
}

test("updating a view joins its board container", async () => {
  const { queries, services } = viewServicesFixture();

  const updated = await services.updateView({ viewId: "view-1", userId: 6, sorting_order: "Descending" });

  assert.equal(updated.projectId, 15);
  assert.equal(updated.sorting_order, "Descending");
  assert.equal(updated.isDefault, false);
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { id: "view-1" });
});

test("applying a view joins its board container", async () => {
  const { queries, services } = viewServicesFixture();

  const applied = await services.applyView({ viewId: "view-1", userId: 6 });

  assert.deepEqual(applied, {
    applied_view_id: "view-1",
    is_default: false,
    view: { id: "view-1", title: "Sprint", projectId: 15 },
  });
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { id: "view-1" });
});

test("deleting a view joins its board container", async () => {
  const { queries, services } = viewServicesFixture();

  const deleted = await services.deleteView("view-1", 6);

  assert.deepEqual(deleted, { id: "view-1", title: "Sprint", projectId: 15 });
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { id: "view-1" });
});

function viewListFixture() {
  const view = {
    id: "view-1",
    userId: 6,
    title: "Sprint",
    slug: null,
    visibility: "Public",
    createdAt: NOW,
    lastUsedAt: NOW,
    owner: { id: 6, email: "owner@example.test", displayName: "Owner" },
    ViewLastUsed: [],
  };
  const project = { id: 15, name: "board", title: "Board" };
  const boardViews = recordingRead([
    { ...view, project_view: { default_view_id: "view-1", user_project_views: [], project } },
  ]);
  const containers = recordingRead([
    { id: "project-view-1", default_view_id: "view-1", default_view: view, user_project_views: [], project },
  ]);
  const { GET } = loadModule("src/lib/mcp/operations/view/operation.ts", {
    "@/lib/prisma": {
      default: {
        project: { findFirst: async () => ({ id: 15 }) },
        view: { count: async () => 1, findMany: boardViews.read },
        project_View: { findMany: containers.read },
      },
    },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/mcp/agents/readRoleGuard": {},
    "@/lib/mcp/idempotency/idempotentResponse": {},
    "@/lib/mcp/operationCrashReport": {
      reportMcpOperationCrash: (_request, error) => {
        throw error;
      },
    },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 } }),
    },
    "@/lib/mcp/tasks/services": {},
    "@/lib/mcp/views/services": {},
    "@/utils/controllers/projects/getAllIncludes": { savedViewBoardAccessWhere: (userId) => ({ ownerId: userId }) },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {
      sanitizeBoardFilters: (value) => value,
      projectVisibleViewRelations: (value) => value,
    },
  });
  return {
    boardViews: boardViews.queries,
    containers: containers.queries,
    list: async (query) => {
      const response = await GET(new NextRequest(`https://app.hypertask.ai/api/mcp/view${query}`));
      assert.equal(response.status, 200);
      return response.json();
    },
  };
}

function assertListedSprint(body) {
  assert.equal(body.total, 1);
  assert.equal(body.views.length, 1);
  assert.equal(body.views[0].id, "view-1");
  assert.equal(body.views[0].is_default, true);
  assert.deepEqual(body.views[0].project, { id: 15, name: "board", title: "Board" });
}

test("listing one board's views joins the container and board", async () => {
  const fixture = viewListFixture();

  assertListedSprint(await fixture.list("?projectId=15"));

  assertJoinedOnce(fixture.boardViews);
  assert.equal(fixture.containers.length, 0);
});

test("listing views across boards joins the default and applied views", async () => {
  const fixture = viewListFixture();

  assertListedSprint(await fixture.list(""));

  assertJoinedOnce(fixture.containers);
  assert.deepEqual(fixture.containers[0].where, { project: { status: "Normal", ownerId: 6 } });
  assert.equal(fixture.boardViews.length, 0);
});

test("the workspace webhook list joins boards, creators, agents and attempts", async () => {
  const project = { id: 15, title: "Board", name: "board" };
  const endpoint = {
    projectId: 15,
    url: "https://hooks.example.test",
    events: ["task.created"],
    active: true,
    lastDeliveryAt: null,
    lastDeliveryOk: null,
    project,
  };
  const subscriptions = recordingRead([
    { ...endpoint, id: "hook-1", teamId: null, secret: "sealed", createdAt: NOW, createdBy: { displayName: "Owner" } },
  ]);
  const agentSubscriptions = recordingRead([
    { ...endpoint, id: "agent-hook-1", agent: { id: "agent-1", displayName: "Runner" } },
  ]);
  const deliveries = recordingRead([
    {
      id: "delivery-1",
      event: "task.created",
      payload: {},
      payloadHash: null,
      status: "delivered",
      attemptCount: 1,
      statusCode: 200,
      error: null,
      createdAt: NOW,
      lastAttemptAt: NOW,
      attempts: [{ attemptNumber: 1, statusCode: 200, durationMs: 12, error: null, attemptedAt: NOW }],
    },
  ]);
  const { listWorkspaceWebhooks } = loadModule("src/lib/mcp/webhooks/workspaceManagement.ts", {
    "@/lib/prisma": {
      default: {
        team: { findFirst: async () => ({ id: "team-1" }) },
        webhookSubscription: { findMany: subscriptions.read },
        agentWebhookSubscription: { findMany: agentSubscriptions.read },
        boardWebhookDelivery: { findMany: deliveries.read },
        project: { findMany: async () => [project] },
      },
    },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/webhooks/signingKeyStore": { webhookSigningKeyHint: () => "whsec_…test" },
    "./ssrfGuard": {},
    "./outbox": {},
  });

  const listed = JSON.stringify(
    await listWorkspaceWebhooks({ userId: 6, teamId: "team-1", endpointId: "hook-1" }),
  );

  for (const id of ["hook-1", "agent-hook-1", "delivery-1"]) assert.ok(listed.includes(`"${id}"`), id);
  assertJoinedOnce(subscriptions.queries);
  assertJoinedOnce(agentSubscriptions.queries);
  assertJoinedOnce(deliveries.queries);
  assert.deepEqual(deliveries.queries[0].where, { subscriptionId: "hook-1" });
});

test("the release digest joins ticket descriptions and labels", async () => {
  const ticket = (uniqueIndex, title) => ({
    uniqueIndex,
    title,
    description: "",
    section: "No Flag",
    deletedAt: null,
    description_: { content: `${title} details` },
    taskLabels: [],
  });
  const later = new Date("2026-12-27T11:00:00.000Z");
  const events = recordingRead([{ timestamp: NOW, task: ticket(1, "[FEATURE] Dark mode") }]);
  const sitting = recordingRead([{ ...ticket(2, "[FEATURE] Calendar"), sectionChangedAt: later }]);
  const { selectShippedTickets } = loadModule("src/lib/rocketDigest/shipped.ts", {
    "@/lib/prisma": {
      default: { taskSectionEvent: { findMany: events.read }, task: { findMany: sitting.read } },
    },
  });

  const shipped = await selectShippedTickets(15, new Date("2026-12-26T00:00:00.000Z"), later);

  assert.deepEqual(shipped, [
    { uniqueIndex: 1, title: "[FEATURE] Dark mode", description: "[FEATURE] Dark mode details", releasedAt: NOW, kind: "feature" },
    { uniqueIndex: 2, title: "[FEATURE] Calendar", description: "[FEATURE] Calendar details", releasedAt: later, kind: "feature" },
  ]);
  assertJoinedOnce(events.queries);
  assertJoinedOnce(sitting.queries);
});
