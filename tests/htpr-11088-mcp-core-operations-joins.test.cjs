const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const created = new Date("2026-12-27T10:00:00.000Z");
const owner = { id: 6, email: "owner@example.com", displayName: "Owner", photoURL: null };
const board = { id: 15, name: "board", title: "Board" };
const viewId = "d706b192-9425-4ca0-99c9-3ebd88ddd16b";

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

function assertJoinedOnce({ queries }) {
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
}

function loadOperation(file, prisma, stubs = {}, agentId = null) {
  return loadModule(`src/lib/mcp/${file}.ts`, {
    "@/lib/prisma": { default: prisma },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: (_write, run) => run(() => undefined) },
    "@/lib/mcp/operationCrashReport": {
      reportMcpOperationCrash: (_request, error) => {
        throw error;
      },
    },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: owner, agentId, teamScope: null }),
      mcpRouteUnauthorizedResponse: async () => Response.json({ success: false }, { status: 401 }),
      withMcpRouteMutationLease: async (_db, _actor, run) => run(),
    },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null, mcpVisibleAgentSelect: () => ({ id: true }) },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, tasks) => tasks },
    "@/lib/realtime/server": { broadcastBoardChange: () => undefined, broadcastTaskChange: () => undefined },
    "@/utils/controllers/projects/getAllIncludes": {
      getProjectWhere: () => ({}),
      getProjectListingWhere: () => ({}),
    },
    ...stubs,
  });
}

function request(path, method = "GET", body) {
  return new NextRequest(`https://app.hypertask.ai/api/mcp/${path}`, {
    method,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function readJson(response, status = 200) {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
}

test("hello joins each board's custom instructions", async () => {
  const projects = recordingRead([
    { ...board, playbook: null, ai_custom_instructions: [{ customInstruction: "Ship small changes" }] },
  ]);
  const { getHelloPayload } = loadOperation(
    "hello/getHelloPayload",
    {
      project: { findMany: projects.read, findFirst: async () => board },
      agent: { findUnique: async () => null },
    },
    { "@/lib/mcp/auth": {}, "@/lib/mcp/agents/scopes": { getAgentRole: async () => "write" } },
  );

  const payload = await getHelloPayload({ user: owner, agentId: null, teamScope: null });

  assert.deepEqual(payload.boards.map(({ id }) => id), [15]);
  assert.equal(payload.conventions[0].instructions, "Ship small changes");
  assertJoinedOnce(projects);
});

test("the blocker list joins each ticket's board and priority", async () => {
  const tasks = recordingRead([
    {
      id: 42,
      uniqueIndex: 7,
      ticketNumber: "QA-7",
      title: "Decision",
      section: "Waiting",
      projectId: 15,
      waitingOnSetAt: created,
      blockerCommentId: 55,
      waitingOnAgentId: null,
      project: board,
      priority: { Priority_Value: "High" },
      blockerComment: {
        id: 55,
        taskId: 42,
        text: "<p>Question: Ship?</p><p>My recommendation: Yes</p>",
        commentText: "",
        activity: null,
        createdAt: created,
        reactions: [],
      },
      comments: [],
    },
  ]);
  const { getBlockers } = loadOperation("operations/inbox/list/blockers", { task: { findMany: tasks.read } });

  const body = await readJson(
    await getBlockers(request("inbox/list?waiting_on=me"), { user: owner, agentId: null, teamScope: null }),
  );

  assert.equal(body.blockers.length, 1);
  assertJoinedOnce(tasks);
});

test("next tasks joins each candidate's priority and labels", async () => {
  const tasks = recordingRead([
    {
      id: 42,
      ticketNumber: "QA-7",
      title: "Ticket",
      section: "Todo",
      waitingOnUserId: null,
      blockerCommentId: null,
      priority: { Priority_Value: "High" },
      dueDate: null,
      createdAt: created,
      taskLabels: [{ label: { id: "label-1", value: "Speed" } }],
      relatedFromTasks: [],
      relatedToTasks: [],
    },
  ]);
  const { GET } = loadOperation(
    "operations/tasks/next/operation",
    {
      project: { findFirst: async () => board },
      section: { findMany: async () => [] },
      task: { findMany: tasks.read },
    },
    { "@/utils/controllers/notifications/inboxZero": { loadDoneTitlesByProject: async () => new Map([[15, new Set()]]) } },
  );

  const body = await readJson(await GET(request("tasks/next?project_id=15")));

  assert.equal(body.tasks[0].priority, "High");
  assert.deepEqual(body.tasks[0].labels, [{ id: "label-1", name: "Speed" }]);
  assertJoinedOnce(tasks);
});

test("moving a ticket joins the moved ticket's detail", async () => {
  const movedTask = recordingRead({ id: 42, projectId: 15, title: "On the target board" });
  const { POST } = loadOperation(
    "operations/tasks/move/operation",
    {
      task: { findFirst: async () => ({ id: 42, projectId: 9, status: "Normal" }), findUnique: movedTask.read },
      user: { findUnique: async () => owner },
      project: { findFirst: async () => ({ id: 15, status: "Normal" }) },
    },
    {
      "@/lib/mcp/tasks/resolveTask": {
        findTaskByIdentifier: async () => ({ id: 42, projectId: 9 }),
        taskIdentifierErrorResponse: () => null,
      },
      "@/lib/mcp/tasks/mappers": {
        mapTaskToDetail: ({ id, projectId, title }) => ({ id, projectId, title }),
        taskDetailInclude: () => ({ priority: true }),
      },
      "@/lib/mcp/tasks/services": {
        validateProjectAccess: async () => ({ project: { id: 15 }, error: null }),
        getSectionForTask: async () => ({ section: { id: 5 }, error: null }),
      },
      "@/utils/controllers/tasks/moveToDifferentBoard": {
        moveTaskToDifferentBoard: async () => ({ success: true, task: { id: 42, projectId: 15 } }),
      },
      "@/utils/controllers/agents/boardMembers": { getAccessibleAgentBoard: async () => board },
    },
  );

  const body = await readJson(
    await POST(request("tasks/move", "POST", { task_id: 42, target_project_id: 15 })),
  );

  assert.deepEqual(body.task, { id: 42, projectId: 15, title: "On the target board" });
  const detail = { queries: movedTask.queries.filter((query) => query.include) };
  assertJoinedOnce(detail);
});

test("listing ticket relations joins both sides of each relation", async () => {
  const related = (id) => ({ id, ticketNumber: `QA-${id}`, title: "Ticket", status: "Normal", projectId: 15, uniqueIndex: id });
  const relations = recordingRead([
    { sourceTaskId: 42, relationType: "RelatedTo", sourceTask: related(42), targetTask: related(43) },
    { sourceTaskId: 44, relationType: "BlockedBy", sourceTask: related(44), targetTask: related(42) },
  ]);
  const { GET } = loadOperation(
    "operations/tasks/relations/operation",
    { taskRelations: { findMany: relations.read } },
    {
      "@/lib/mcp/tasks/resolveTask": {
        findTaskByIdentifier: async () => ({ id: 42 }),
        taskIdentifierErrorResponse: () => null,
        validateTaskIdentifier: () => ({ valid: true }),
      },
    },
  );

  const body = await readJson(await GET(request("tasks/relations?task_id=42")));

  assert.deepEqual(
    body.relations.map(({ direction, otherTask }) => [direction, otherTask.id]),
    [["outgoing", 43], ["incoming", 44]],
  );
  assertJoinedOnce(relations);
});

test("reading a view joins its owner, last use and board", async () => {
  const views = recordingRead({
    id: viewId,
    title: "Open work",
    slug: "open-work",
    visibility: "Public",
    createdAt: created,
    lastUsedAt: created,
    board_filters: null,
    project_view_id: "project-view-1",
    owner,
    ViewLastUsed: [],
    project_view: { default_view_id: viewId, project: board },
  });
  const { GET } = loadOperation(
    "operations/view/[viewId]/operation",
    { view: { findFirst: views.read }, project: { findMany: async () => [{ id: 15 }] } },
    {
      "@/lib/mcp/views/services": {},
      "@/lib/mcp/views/viewRefusal": {},
      "@/models/Views/model": {},
      "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (filters) => filters },
      "@/utils/controllers/projects/views/viewsHelperAPIfunctions": { getViewUrl: (projectId, slug) => `${projectId}/${slug}` },
    },
  );

  const body = await readJson(
    await GET(request(`view/${viewId}`), { params: Promise.resolve({ viewId }) }),
  );

  assert.deepEqual(body.view.project, board);
  assert.equal(body.view.is_default, true);
  assertJoinedOnce(views);
});

test("assigning a person joins the people and agents on the ticket", async () => {
  const assignees = recordingRead([{ userId: 6, user: owner, agent: null, agentAssigner: null }]);
  const { POST } = loadOperation(
    "operations/assignees/assign/operation",
    {
      task: { findMany: async () => [{ id: 42, projectId: 15 }] },
      user: { findUnique: async () => owner },
      assignees: { findMany: assignees.read },
    },
    {
      "@/lib/mcp/tasks/resolveTask": { taskIdentifierErrorResponse: () => null },
      "@/lib/mcp/tasks/mappers": { mapTaskAssignee: ({ user }) => ({ id: user.id, type: "person" }) },
      "@/utils/controllers/assignees/assign": {
        default: async () => ({ status: 200, json: { assignStatus: "Assigned", assignmentOutcome: "created" } }),
      },
      "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [6] },
      "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
      "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => true },
    },
  );

  const body = await readJson(await POST(request("assignees/assign", "POST", { task_id: 42, user_id: 6 })));

  assert.deepEqual(body.assignees, [{ id: 6, type: "person", userId: 6 }]);
  assert.equal(body.assignmentOutcome, "created");
  assertJoinedOnce(assignees);
});

test("deleting an agent webhook joins the agent that owns it", async () => {
  const subscriptions = recordingRead({ id: "sub-1", agentId: "agent-1", agent: { userId: 6 } });
  const managed = [];
  const { DELETE } = loadOperation(
    "operations/webhooks/operation",
    { agentWebhookSubscription: { findUnique: subscriptions.read } },
    {
      "@/lib/webhooks/signingKeyStore": {},
      "@/lib/mcp/webhooks/ssrfGuard": {},
      "@/lib/agentWebhooks/management": {
        AgentWebhookInputError: class extends Error {},
        manageAgentWebhook: async ({ action, agentId }) => managed.push([action, agentId]),
      },
    },
    "agent-1",
  );

  const body = await readJson(await DELETE(request("webhooks?id=sub-1", "DELETE")));

  assert.deepEqual(body, { success: true, deleted: "sub-1" });
  assert.deepEqual(managed, [["delete", "agent-1"]]);
  assertJoinedOnce(subscriptions);
});
