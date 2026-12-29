const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const originalEnv = { CRON_SECRET: process.env.CRON_SECRET, NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL };
test.beforeEach(() => {
  process.env.CRON_SECRET = "fixture-secret";
  process.env.NEXT_PUBLIC_APP_URL = "https://fixture.test";
});
test.afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const cronRequest = (path) =>
  new Request(`https://fixture.test${path}`, { headers: { authorization: "Bearer fixture-secret" } });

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

function dueDateHarness({ assignees = [], lastDueDate = null, muted = [] } = {}) {
  const started = [];
  const createMany = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const gated = (name, result) => async () => {
    started.push(name);
    await gate;
    return result;
  };
  const prisma = {
    assignees: { findMany: gated("recipients", assignees.map((userId) => ({ userId }))) },
    notification: {
      findFirst: gated("lastDueDate", lastDueDate),
      create: async () => assert.fail("Notifications must be written in one batch"),
      createMany: async (query) => {
        createMany.push(query);
        return { count: query.data.length };
      },
    },
    projectMute: { findMany: async () => muted.map((userId) => ({ userId })) },
  };
  const controller = loadModule("src/utils/controllers/tasks/invokeDueDate.ts", { "@/lib/prisma": { default: prisma } });
  return { controller, started, createMany, release };
}

test("overdue notifications overlap both reads and save every recipient in one write", async () => {
  const h = dueDateHarness({ assignees: [8, 9, 7], lastDueDate: { fromUserId: 5, fromAgentId: "agent-1" }, muted: [9] });

  const pending = h.controller.createDueDateOverdueNotifications(42, 15, 7);
  await new Promise((resolve) => setImmediate(resolve));
  const startedBeforeRelease = [...h.started];
  h.release();
  await pending;

  assert.deepEqual(startedBeforeRelease.sort(), ["lastDueDate", "recipients"]);
  const shared = {
    status: "Normal", seen: false, fromUserId: 5, fromAgentId: "agent-1", taskId: 42, projectId: 15, type: "TaskOverdue",
  };
  assert.deepEqual(h.createMany, [{ data: [{ ...shared, userId: 7 }, { ...shared, userId: 8 }] }]);
});

test("overdue notifications fall back to the ticket creator as sender", async () => {
  const h = dueDateHarness();
  h.release();

  await h.controller.createDueDateOverdueNotifications(42, 15, 7);

  assert.deepEqual(h.createMany, [{
    data: [{ status: "Normal", seen: false, userId: 7, fromUserId: 7, taskId: 42, projectId: 15, type: "TaskOverdue" }],
  }]);
});

for (const [label, userIds] of [["no recipients", []], ["only muted recipients", [9]]]) {
  test(`task notifications write nothing for ${label}`, async () => {
    const h = dueDateHarness({ muted: [9] });

    const notified = await h.controller.createTaskNotifications({
      fromUserId: 5, projectId: 15, taskId: 42, type: "TaskReminder", userIds,
    });

    assert.deepEqual(notified, []);
    assert.deepEqual(h.createMany, []);
  });
}

function relationHarness(targets) {
  const current = recordingRead({ id: 1, parentTaskId: null, subTasks: [] });
  const preload = recordingRead(targets);
  const created = [];
  const prisma = {
    task: { findFirst: current.read, findMany: preload.read },
    taskRelations: {
      findMany: async () => [],
      create: async ({ data }) => {
        created.push(data);
        return { id: created.length, ...data };
      },
    },
  };
  const { addRelatedTasks } = loadModule("src/utils/controllers/tasks/addRelatedTasks.ts", {
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": {
      getProjectWhere: (userId, agentId, teamScope) => ({ userId, agentId, teamScope }),
    },
  });
  return { addRelatedTasks, current, preload, created };
}

test("related tickets load in one read and link in the requested order", async () => {
  const h = relationHarness([
    { id: 103, title: "Third", projectId: 16, uniqueIndex: 2 },
    { id: 102, title: "Second", projectId: 15, uniqueIndex: 3 },
    { id: 101, title: "First", projectId: 15, uniqueIndex: 2 },
  ]);

  const result = await h.addRelatedTasks({
    currentTaskId: "1",
    relatedTasks: [
      { projectId: 15, uniqueIndex: "2" },
      { projectId: 99, uniqueIndex: 2 },
      { projectId: "15", uniqueIndex: 3, relationType: "Duplicate" },
      { projectId: 15, uniqueIndex: 404 },
      { projectId: 16, uniqueIndex: 2 },
    ],
  }, 7);

  assert.equal(result.status, 200);
  assert.deepEqual(h.created, [
    { sourceTaskId: 1, targetTaskId: 101, relationType: "RelatedTo" },
    { sourceTaskId: 1, targetTaskId: 102, relationType: "Duplicate" },
    { sourceTaskId: 1, targetTaskId: 103, relationType: "RelatedTo" },
  ]);
  assert.deepEqual(result.json.map(({ targetTaskId }) => targetTaskId), [101, 102, 103]);
  assert.deepEqual(h.preload.queries.map(({ where }) => where), [{
    OR: [
      { projectId: 15, uniqueIndex: 2 },
      { projectId: 99, uniqueIndex: 2 },
      { projectId: 15, uniqueIndex: 3 },
      { projectId: 15, uniqueIndex: 404 },
      { projectId: 16, uniqueIndex: 2 },
    ],
    project: { status: "Normal", userId: 7, agentId: undefined, teamScope: undefined },
  }]);
  assert.deepEqual(h.current.queries.map(({ where }) => where.id), [1]);
});

test("related ticket preload keeps the agent team scope", async () => {
  const h = relationHarness([{ id: 101, title: "First", projectId: 15, uniqueIndex: 2 }]);
  const teamScope = { teamId: "team-1" };

  const result = await h.addRelatedTasks(
    { currentTaskId: "1", relatedTasks: [{ projectId: 15, uniqueIndex: 2 }] }, 7, "agent-1", teamScope,
  );

  assert.equal(result.status, 200);
  assert.deepEqual(h.preload.queries[0].where, {
    OR: [{ projectId: 15, uniqueIndex: 2 }],
    project: { status: "Normal", userId: 7, agentId: "agent-1", teamScope },
  });
});

test("related tickets on inaccessible boards are skipped by the scoped target read", async () => {
  const h = relationHarness([]);

  const result = await h.addRelatedTasks({ currentTaskId: "1", relatedTasks: [{ projectId: 99, uniqueIndex: 2 }] }, 7);

  assert.deepEqual(result, { status: 200, json: [] });
  assert.deepEqual(h.preload.queries.map(({ where }) => where), [{
    OR: [{ projectId: 99, uniqueIndex: 2 }],
    project: { status: "Normal", userId: 7, agentId: undefined, teamScope: undefined },
  }]);
  assert.deepEqual(h.created, []);
});

test("batch get joins ticket relations and reports missing tickets", async () => {
  const { queries, read } = recordingRead([{ id: 2 }, { id: 1 }]);
  const { handleBatchBody } = loadModule("src/lib/mcp/tasks/batchTasks.ts", {
    "@/lib/prisma": { default: { task: { findMany: read } } },
    "@/lib/api/refusal": {},
    "@/lib/planLimits": {},
    "@/lib/mcp/operationCrashReport": {},
    "@/lib/mcp/agents/scopes": {},
    "@/lib/mcp/tasks/mappers": { taskMcpGetInclude: () => ({ project: true }), mapTaskToMcpGetResponse: (task) => task },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, tasks) => tasks },
    "@/lib/mcp/tasks/resolveTask": {},
    "@/lib/mcp/tasks/updateTask": {},
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [] },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ ownerId: userId }) },
  });
  const ctx = { user: { id: 7, email: "actor@example.test" }, agentId: null, teamScope: null };

  const response = await handleBatchBody(cronRequest("/api/mcp/tasks/batch"), ctx, { op: "get", task_ids: [1, 2, 3] });

  assert.deepEqual(await response.json(), { success: true, tasks: [{ id: 1 }, { id: 2 }], notFound: [3] });
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { id: { in: [1, 2, 3] }, project: { ownerId: 7 } });
});

test("board analytics join the owner and capture the created board", async () => {
  const owner = { id: 123, uid: "user-123", email: "owner@example.test" };
  const { queries, read } = recordingRead({ id: 15, teamId: "team-1", seeded: false, owner });
  const captures = [];
  const { captureBoardCreated } = loadModule("src/lib/telemetry/savedWorkAnalytics.ts", {
    "server-only": {},
    "@/lib/prisma": { default: { project: { findUnique: read }, section: { findMany: async () => [] } } },
    "@/lib/flags": { FEATURE_FLAG_OWNER_USER_ID: 1, FEATURE_FLAG_QA_USER_ID: 2 },
    "./analyticsOccurrences": {
      captureAnalyticsOccurrence: async (userId, event) => { captures.push([userId, event]); },
      serverAnalyticsProperties: () => ({}),
    },
    "./activationCompleted": {},
  });

  await captureBoardCreated(15, "manual", { userId: 123 }, new Date("2026-12-27T12:00:00Z"));

  assert.deepEqual(captures, [[123, "board_created"]]);
  assertJoinedOnce(queries);
  assert.deepEqual(queries[0].where, { id: 15 });
});

test("heartbeat recovery joins the chat session and delivers the saved reply", async () => {
  const heartbeatAt = new Date("2026-12-27T12:00:00.000Z");
  const execution = loadModule("src/app/api/ai/_lib/heartbeatExecution.ts", {
    "@/lib/redis": { getRedis: async () => assert.fail("Unexpected Redis operation") },
  });
  const ids = execution.heartbeatExecutionIds("native-1", heartbeatAt);
  const { queries, read } = recordingRead([{
    id: ids.assistantMessageId, role: "assistant", content: "Saved reply", createdAt: heartbeatAt,
    isDelivered: true, sessionId: "session-1", session: { userId: 7, agentId: "native-1" },
  }]);
  const delivered = [];
  const route = loadModule("src/app/api/cron/native-agent-heartbeat/route.ts", {
    "next/server": { NextResponse: Response, after: () => {} },
    "@prisma/client": { Prisma: {} },
    "@/lib/prisma": {
      default: {
        agent: { findMany: async () => [{ id: "native-1", userId: 7, displayName: "Agent", heartbeatAt }] },
        chatMessage: { findMany: read },
      },
    },
    "@/lib/ai/chatAlerts/service": {},
    "@/utils/controllers/notifications/getStructuredInboxForAgent": {},
    "@/lib/flags": { withFeatureFlagSnapshot: (run) => run() },
    "@/lib/realtime/server": { broadcastInboxChange: async () => {} },
    "@/app/api/ai/_lib/heartbeatExecution": {
      ...execution,
      getHeartbeatExecution: async () => null,
      orderByOldestHeartbeatAttempt: async (agents) => agents,
      recordHeartbeatAttempt: async () => {},
    },
    "@/lib/aiAllowancePolicy": {},
    "./agentMessageDelivery": {
      deliverAgentMessageNotification: async ({ content }) => {
        delivered.push(content);
        return "created";
      },
    },
  });

  const response = await route.GET(cronRequest("/api/cron/native-agent-heartbeat"));

  assert.deepEqual(await response.json(), { agents: 1, woken: 1, failed: [] });
  assert.deepEqual(delivered, ["Saved reply"]);
  assertJoinedOnce(queries);
});

test("the flag column audit joins and checks the current description", async () => {
  const { queries, read } = recordingRead([
    { uniqueIndex: 1, description: "old", description_: { content: "blocked" } },
    { uniqueIndex: 2, description: "clear", description_: null },
  ]);
  const flag = { key: "fixture-flag", mode: "OFF" };
  const route = loadModule("src/app/api/cron/flag-column-audit/route.ts", {
    "@/lib/prisma": { default: { section: { findMany: async () => [{ id: 10 }] }, task: { findMany: read } } },
    "@/lib/flags": { listFeatureFlagModes: async () => [flag] },
    "@/lib/flags/taskColumn": {
      unreleasedTicketFlags: ({ description }, flags) => (description === "blocked" ? flags : []),
    },
  });

  const response = await route.GET(cronRequest("/api/cron/flag-column-audit"));

  assert.deepEqual(await response.json(), { checked: 2, mismatches: [{ ticket: "HTPR-1", flags: [flag] }] });
  assertJoinedOnce(queries);
});
