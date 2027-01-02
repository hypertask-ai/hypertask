const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest, NextResponse } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const ORIGIN = "https://app.hypertask.ai";

function recordedRead(result) {
  const queries = [];
  return {
    queries,
    read: async (query) => {
      queries.push(query);
      return result;
    },
  };
}

function postJson(path, body) {
  return new NextRequest(`${ORIGIN}${path}`, { method: "POST", body: JSON.stringify(body) });
}

async function sendFeedback(project) {
  const projectRead = recordedRead(project);
  const created = [];
  const assigned = [];
  const { POST } = loadModule("src/app/api/feedback/route.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/realtime/server": {},
    "@/lib/storage/hypertasksS3": {},
    "@/utils/controllers/assignees/assign": {
      default: async (_user, recipientId) => {
        assigned.push(recipientId);
        return { status: 200 };
      },
    },
    "@/utils/controllers/tasks/createTaskCore": {
      createProvisionedTaskCore: async (options) => {
        created.push(options);
        return { task: { id: 99 } };
      },
    },
    "@/lib/prisma": {
      default: {
        user: { findUnique: async () => ({ id: 6, displayName: "Ann", email: "ann@example.test" }) },
        project: { findFirst: projectRead.read },
        label: { findFirst: async ({ where }) => ({ id: where.value }) },
        member: { findMany: async () => [{ userId: 9 }] },
      },
    },
  });
  const response = await POST(postJson("/api/feedback", { text: "Broken" }));
  return {
    status: response.status,
    body: await response.json(),
    queries: projectRead.queries,
    created,
    assigned,
  };
}

test("feedback joins the destination section and files the ticket there", async () => {
  const sent = await sendFeedback({
    uniqueIdentifier: "HTPR",
    ownerId: 8,
    section: [{ id: 4389, section_title: "Backlog" }],
  });

  assert.deepEqual(sent.queries, [
    {
      relationLoadStrategy: "join",
      where: { id: 15, status: "Normal" },
      select: {
        uniqueIdentifier: true,
        ownerId: true,
        section: {
          where: { deleted: false, visibility: true, id: 4389 },
          take: 1,
          select: { id: true, section_title: true },
        },
      },
    },
  ]);
  assert.deepEqual([sent.status, sent.body], [200, { success: true }]);
  assert.equal(sent.created.length, 1);
  assert.deepEqual(
    [sent.created[0].sectionId, sent.created[0].sectionTitle, sent.created[0].projectIdentifier],
    [4389, "Backlog", "HTPR"],
  );
  assert.deepEqual(sent.assigned, [8, 9]);
});

test("feedback still fails without creating a ticket when the board or section is missing", async (context) => {
  context.mock.method(console, "error", () => {});
  for (const project of [null, { uniqueIdentifier: "HTPR", ownerId: 8, section: [] }]) {
    const sent = await sendFeedback(project);
    assert.deepEqual(
      [sent.status, sent.body],
      [500, { success: false, error: "Unable to send feedback" }],
    );
    assert.deepEqual([sent.created, sent.assigned], [[], []]);
  }
});

const core = loadModule("src/lib/productionSmoke/coreActions.ts", { "@/lib/productionSmoke/lock": {} });
const smokeResult = { ok: true, kind: "pass", steps: [], cleanup: [] };
const smokeProject = (agent = {}) => ({
  id: 15,
  section: [
    { id: 1, section_title: core.CORE_SMOKE_BASE_SECTION },
    { id: 2, section_title: core.CORE_SMOKE_ALT_SECTION },
  ],
  members: [
    {
      agent: {
        id: "smoke-agent",
        displayName: core.CORE_SMOKE_AGENT_NAME,
        revokedAt: null,
        ...agent,
      },
    },
  ],
});

async function runSmoke(project) {
  const projectRead = recordedRead(project);
  const fixtures = [];
  const { POST } = loadModule("src/app/api/ops/core-actions-smoke/route.ts", {
    "@/lib/prisma": {
      default: {
        user: {
          findUnique: async () => ({ id: 985, email: "smoke@example.test", displayName: "Smoke", photoURL: null }),
        },
        project: { findFirst: projectRead.read },
        task: { findFirst: async () => ({ id: 38743 }) },
      },
    },
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      validateMcpAuth: async () => ({ user: { id: 985 }, agentId: null }),
    },
    "@/lib/auth/session": { SESSION_COOKIE: "session", signSession: () => "signed" },
    "@/lib/productionSmoke/quietEmail": { silenceCoreSmokeEmail: async () => {} },
    "@/lib/productionSmoke/pruneFixture": { pruneCoreSmokeFixture: async () => {} },
    "@/lib/productionSmoke/lock": {
      CoreSmokeLockUnavailableError: class extends Error {},
      withCoreSmokeLock: async (_key, run) => run(new AbortController().signal),
    },
    "@/lib/productionSmoke/coreActions": {
      ...core,
      runCoreActionsSmoke: async ({ fixture }) => {
        fixtures.push(fixture);
        return smokeResult;
      },
    },
  });
  const response = await POST(
    postJson("/api/ops/core-actions-smoke", {
      projectId: 15,
      taskId: 38743,
      baseSectionId: 1,
      altSectionId: 2,
      agentId: "smoke-agent",
      runId: "htpr-11633",
    }),
  );
  return {
    status: response.status,
    body: await response.json(),
    queries: projectRead.queries,
    fixtures,
  };
}

test("core smoke joins the fixture sections and member agent and returns the run result", async () => {
  const smoke = await runSmoke(smokeProject());

  assert.deepEqual(smoke.queries, [
    {
      relationLoadStrategy: "join",
      where: { id: 15, ownerId: 985, title: core.CORE_SMOKE_BOARD_TITLE, status: "Normal" },
      select: {
        id: true,
        section: {
          where: { id: { in: [1, 2] }, deleted: false },
          select: { id: true, section_title: true },
        },
        members: {
          where: { agentId: "smoke-agent" },
          select: { agent: { select: { id: true, displayName: true, revokedAt: true } } },
        },
      },
    },
  ]);
  assert.deepEqual([smoke.status, smoke.body], [200, { success: true, result: smokeResult }]);
  assert.deepEqual(smoke.fixtures, [
    {
      projectId: 15,
      taskId: 38743,
      baseSectionId: 1,
      altSectionId: 2,
      userId: 985,
      userDisplayName: "Smoke",
      agentId: "smoke-agent",
      agentDisplayName: core.CORE_SMOKE_AGENT_NAME,
    },
  ]);
});

test("core smoke still refuses a missing or mismatched fixture", async () => {
  for (const project of [
    null,
    { ...smokeProject(), section: [] },
    { ...smokeProject(), members: [] },
    smokeProject({ revokedAt: new Date(0) }),
  ]) {
    const smoke = await runSmoke(project);
    assert.deepEqual(
      [smoke.status, smoke.body],
      [409, { success: false, error: "Fixture does not match the dedicated core-smoke board" }],
    );
    assert.deepEqual(smoke.fixtures, []);
  }
});

const agent = {
  id: "native-1",
  userId: 7,
  displayName: "Agent",
  heartbeatAt: new Date("2026-10-09T00:00:00Z"),
};
const claimedAt = new Date("2026-10-09T00:10:00Z");

async function runHeartbeat(context, probe) {
  const previousUrl = process.env.NEXT_PUBLIC_APP_URL;
  process.env.NEXT_PUBLIC_APP_URL = ORIGIN;
  context.after(() => {
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = previousUrl;
  });
  const probeRead = recordedRead(probe);
  const inboxReads = [];
  const updates = [];
  const { GET } = loadModule("src/app/api/cron/native-agent-heartbeat/route.ts", {
    "next/server": { NextResponse, after: () => {} },
    "@/lib/prisma": {
      default: {
        agent: {
          findMany: async () => [agent],
          findFirst: probeRead.read,
          updateMany: async (query) => {
            updates.push(query);
            return { count: 1 };
          },
        },
        chatMessage: { findMany: async () => [] },
        $queryRaw: async () => [{ databaseNow: new Date(claimedAt.getTime() + 1000) }],
      },
    },
    "@/lib/flags": { withFeatureFlagSnapshot: (run) => run() },
    "@/utils/controllers/notifications/getStructuredInboxForAgent": {
      agentInboxVisibilityWhere: (userId, window) => ({ userId, window }),
      getStructuredInboxForAgent: async (query) => {
        inboxReads.push(query);
        return { ok: true, notifications: [] };
      },
    },
    "@/app/api/ai/_lib/heartbeatExecution": {
      heartbeatExecutionIds: () => ({ executionId: "execution-1" }),
      getHeartbeatExecution: async () => null,
      heartbeatRecoveryAllowsNewClaim: (outcome) => outcome === "clear",
      orderByOldestHeartbeatAttempt: async (agents) => agents,
      recordHeartbeatAttempt: async () => {},
    },
    "@/lib/cronAuthorization": { hasValidCronAuthorization: () => true },
    "@/lib/ai/chatAlerts/service": {},
    "@/lib/realtime/server": {},
    "@/lib/aiAllowancePolicy": {},
    "./agentMessageDelivery": {},
  });
  const response = await GET(new Request(`${ORIGIN}/api/cron/native-agent-heartbeat`));
  return {
    status: response.status,
    body: await response.json(),
    queries: probeRead.queries,
    inboxReads,
    updates,
  };
}

const window = { after: agent.heartbeatAt, through: claimedAt };
const cursorUpdate = {
  where: { id: agent.id, heartbeatAt: agent.heartbeatAt },
  data: { heartbeatAt: claimedAt },
};

test("heartbeat joins the inbox probe and skips the full inbox when it is empty", async (context) => {
  const run = await runHeartbeat(context, { notificationsToAgent: [] });

  assert.deepEqual(run.queries, [
    {
      relationLoadStrategy: "join",
      where: { id: agent.id, userId: agent.userId, revokedAt: null },
      select: {
        notificationsToAgent: {
          where: { userId: agent.userId, window },
          select: { id: true },
          take: 1,
        },
      },
    },
  ]);
  assert.deepEqual([run.status, run.body], [200, { agents: 1, woken: 0, failed: [] }]);
  assert.deepEqual(run.inboxReads, []);
  assert.deepEqual(run.updates, [cursorUpdate]);
});

test("heartbeat still loads the full inbox when the probe finds an item", async (context) => {
  const run = await runHeartbeat(context, { notificationsToAgent: [{ id: 1 }] });

  assert.deepEqual([run.status, run.body], [200, { agents: 1, woken: 0, failed: [] }]);
  assert.deepEqual(run.inboxReads, [{ userId: agent.userId, agentId: agent.id, window }]);
  assert.deepEqual(run.updates, [cursorUpdate]);
});

test("heartbeat still reports a missing agent without moving its cursor", async (context) => {
  context.mock.method(console, "error", () => {});
  const run = await runHeartbeat(context, null);

  assert.equal(run.status, 500);
  assert.deepEqual(run.inboxReads, []);
  assert.deepEqual(run.updates, []);
});
