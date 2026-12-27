const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const actor = { id: 7, email: "actor@example.test", displayName: "Actor" };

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

function jsonRequest(body) {
  return new Request("https://app.example.test/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function pageLinkHarness(taskTeamId) {
  const page = recordingRead({ id: 20, taskId: null, project: { teamId: "team-1" } });
  const task = recordingRead({ id: 42, project: { teamId: taskTeamId } });
  const links = [];
  const tx = {
    $queryRaw: async () => [{ id: 20 }],
    page: { findFirst: page.read },
    task: { findFirst: task.read },
    pageTaskLink: { upsert: async ({ create }) => links.push(create) },
  };
  const route = loadModule("src/app/api/pages/[publicId]/links/route.ts", {
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 7 }) },
    "@/lib/prisma": { default: { $transaction: async (work) => work(tx) } },
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: (userId) => ({ ownerId: userId }) },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
  });
  const link = () => route.POST(jsonRequest({ task_id: 42 }), { params: Promise.resolve({ publicId: "page-1" }) });
  return { page, task, links, link };
}

test("linking a page joins the page and ticket boards and saves the link", async () => {
  const { page, task, links, link } = pageLinkHarness("team-1");

  const response = await link();

  assert.equal(response.status, 200);
  assert.deepEqual(links, [{ pageId: 20, taskId: 42, createdById: 7 }]);
  assertJoinedOnce(page.queries);
  assertJoinedOnce(task.queries);
  assert.deepEqual(page.queries[0].where, { publicId: "page-1", project: { status: "Normal", ownerId: 7 } });
  assert.deepEqual(task.queries[0].where, {
    id: 42,
    status: { not: "Deleted" },
    project: { status: "Normal", ownerId: 7 },
  });
});

test("linking a page to another team's ticket is still refused", async () => {
  const { links, link } = pageLinkHarness("team-2");

  const response = await link();

  assert.equal(response.status, 403);
  assert.deepEqual(links, []);
});

test("restoring a description joins the current text and saves the older version", async () => {
  const { queries, read } = recordingRead({ id: 42, projectId: 15, description_: { content: "<p>Now</p>" } });
  const writes = [];
  const route = loadModule("src/app/api/tasks/[taskId]/description-restore/route.ts", {
    "@/lib/prisma": {
      default: {
        task: { findFirst: read },
        docVersion: { findFirst: async () => ({ contentHtml: "<p>Before</p>", version: 3 }) },
      },
    },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, work) => work() },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ userId: 7, user: actor, agentId: null }) },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
    "@/utils/controllers/tasks/assertTaskAccess": { taskAccessWhere: (_userId, id) => ({ id }) },
    "@/utils/controllers/tasks/single": {
      updateTaskSingle: async (...args) => {
        writes.push(args);
        return { status: 200 };
      },
    },
    "@/lib/realtime/server": {
      broadcastBoardChange: async () => undefined,
      broadcastTaskChange: async () => undefined,
    },
  });

  const response = await route.POST(jsonRequest({ version_id: 9 }), { params: Promise.resolve({ taskId: "42" }) });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, restored_from_version: 3 });
  assert.deepEqual(writes, [
    [{ id: 42, description: "<p>Before</p>" }, actor, undefined, { expectedDescription: "<p>Now</p>" }],
  ]);
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { id: 42, AND: [{ project: { ownerId: 7 } }] });
});

test("a chat turn joins the session agent and refuses external agents", async () => {
  const { queries, read } = recordingRead({ agent: { runtimeType: "EXTERNAL" } });
  const { loadTurnModel } = loadModule("src/lib/ai/chatStream/turnModel.ts", {
    "@/lib/prisma": { default: { chatSession: { findFirst: read } } },
    "@/lib/ai/htpr7038ModelReset": {},
    "@/app/api/ai/_lib/modelProvider": {},
    "@/app/api/ai/_lib/tokenPassOrder": {},
    "@/app/api/ai/_lib/aiFunding": {},
    "@/lib/aiModelOptions": {},
    "@/app/api/ai/_lib/chatTeamContext": {},
    "@/lib/systemModelLadder": {},
    "@/lib/aiProviders": {},
    "@/lib/aiModelPreferences": {},
    "@/app/api/ai/_lib/planGate": {},
    "@/app/api/ai/_lib/byokKeys": {},
    "@/lib/nativeAgent/modelPin": {},
    "@/app/api/ai/_lib/providerGate": {},
    "@/app/api/ai/_lib/autoModel": {},
    "@/lib/ai/chatStream/errors": {},
    "@/lib/ai/chatStream/request": {},
    "@/lib/ai/chatStream/types": {},
    "@/lib/ai/tools/helpers": {},
    "@/lib/ai/chatStream/models": {},
  });

  const response = await loadTurnModel({ session_id: "chat-1" }, actor);

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "External agents are chatted with from Agent Chat" });
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { id: "chat-1", userId: 7 });
});

test("the members settings page joins each member with their person", async () => {
  const members = [{ userId: 8, role: "Member", user: { displayName: "Anna", email: "anna@example.test" } }];
  const { queries, read } = recordingRead({ title: "Work", ownerId: 7, members });
  const { readSettingsPage } = loadModule("src/lib/ai/settings/actions.ts", {
    "@/lib/prisma": { default: { project: { findFirst: read } } },
    "@/lib/themeVisibilityServer": {},
    "@/lib/themePreferences": {},
    "@/utils/controllers/projects/setMemberRole": { default: async () => undefined },
    "@/utils/controllers/notifications/updateNotificationMatrix": {},
    "@/lib/realtime/server": {},
    "./team": { readTeamSettingsPage: async () => ({}) },
    "./teamAreas": {},
  });

  const page = await readSettingsPage(7, { section: "members", projectId: 15 });

  assert.deepEqual(page, { board: "Work", ownerId: 7, canChangeRoles: true, members });
  assertJoinedOnce(queries);
  assert.equal(queries[0].where.id, 15);
});

test("moving a ticket between boards joins the moved ticket it returns", async () => {
  const { queries, read } = recordingRead({ id: 42, projectId: 16, uniqueIndex: 5 });
  const { createMoveTaskBetweenBoardsTool } = loadModule("src/lib/ai/tools/moveTaskBetweenBoards.ts", {
    ai: { tool: (definition) => definition },
    "@/lib/prisma": { default: { user: { findUnique: async () => actor }, task: { findUnique: read } } },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: async () => ({}),
      getSectionForTask: async () => ({ section: { id: 101 } }),
    },
    "@/utils/controllers/tasks/moveToDifferentBoard": {
      moveTaskToDifferentBoard: async () => ({ success: true, task: null }),
    },
    "@/lib/realtime/server": { broadcastBoardChange: async () => undefined },
    "@/lib/mcp/tasks/mappers": { taskDetailInclude: () => ({ project: true }) },
    "@/lib/mcp/boards/links": { buildMcpTaskUrl: (projectId, index) => `ticket:${projectId}/${index}` },
    "@/lib/ai/tools/constants": { TOOL_TASK_ID_DESCRIPTION: "Ticket id" },
    "@/lib/ai/tools/execution": {
      withToolErrors: (execute) => execute,
      resolveTaskForTool: async () => ({ task: { id: 42, projectId: 15 } }),
    },
    "@/lib/ai/tools/helpers": {
      buildActivityUser: (user) => user,
      mapTaskToDetail: (task) => task,
      sanitizeForJson: (value) => value,
    },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, tasks) => tasks },
  });
  const tool = createMoveTaskBetweenBoardsTool({ sendStatus: () => undefined, user: actor, actingAgentId: null })
    .hypertask_move_task_between_boards;

  const result = await tool.execute(tool.inputSchema.parse({ task_id: 42, target_project_id: 16 }));

  assert.equal(result.success, true);
  assert.deepEqual(result.task, { id: 42, projectId: 16, uniqueIndex: 5 });
  assert.equal(result.url, "ticket:16/5");
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { id: 42 });
});

test("the flag list joins each latest change with the person who made it", async () => {
  const changes = [];
  const { queries, read } = recordingRead(changes);
  const { FEATURE_FLAG_KEYS, listFeatureFlagModes } = loadModule("src/lib/flags.ts", {
    "@/lib/prisma": { default: { featureFlag: { findMany: async () => [] }, featureFlagChange: { findMany: read } } },
  });
  const [key] = FEATURE_FLAG_KEYS;
  const change = { oldMode: null, newMode: "OFF", reason: null, createdAt: new Date("2026-12-27T10:00:00.000Z") };
  changes.push({ key, agentName: null, user: actor, ...change });

  const rows = await listFeatureFlagModes({ includeLastChange: true });

  assert.deepEqual(rows.find((row) => row.key === key).lastChange, { ...change, actorName: "Actor" });
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].distinct, ["key"]);
});
