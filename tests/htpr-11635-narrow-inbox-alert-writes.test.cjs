const assert = require("node:assert/strict");
const test = require("node:test");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 985;
const TASK_ID = 42;
const MARKER_MESSAGE = "htpr-7840-blocked-inbox-dismissal";
const ARCHIVED_AT = new Date("2027-01-01T10:00:00.000Z");

const project = (row, select) => row && select
  ? Object.fromEntries(Object.keys(select).filter((field) => select[field]).map((field) => [field, row[field]]))
  : row;

function loadNotificationRoute(name, prisma) {
  const broadcasts = [];
  const route = loadModule(`src/lib/api/notification-writes/${name}.ts`, {
    "./board-access": { boardAccessNotificationWrite: async () => null },
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": {},
    "@/lib/realtime/server": {
      socketIdFromHeader: () => undefined,
      broadcastInboxChange: (...args) => broadcasts.push(args),
    },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  });
  return { route, broadcasts };
}

function unarchiveHarness({ marker }) {
  const archived = {
    id: 701, taskId: TASK_ID, userId: USER_ID, type: "Comment", status: "Archive",
    message: "Original comment", seen: false, archivedAt: ARCHIVED_AT,
  };
  const calls = { reads: [], restored: [], removed: [] };
  const tx = {
    notification: {
      findFirst: async (query) => {
        calls.reads.push(query);
        return project(query.where.message === MARKER_MESSAGE ? marker : archived, query.select);
      },
      updateMany: async (query) => { calls.restored.push(query); return { count: 1 }; },
      delete: async (query) => { calls.removed.push(query); return marker; },
    },
  };
  const { route, broadcasts } = loadNotificationRoute("mark-done", {
    task: { findFirst: async () => ({ id: TASK_ID, projectId: 15, waitingOnSetAt: null, createdAt: new Date(0) }) },
    $transaction: async (work) => work(tx),
  });
  const run = () => route.POST(
    { headers: new Headers(), json: async () => ({ id: -TASK_ID, taskId: TASK_ID }) },
    { userId: USER_ID },
  );
  return { archived, calls, broadcasts, run };
}

test("undoing a blocked row archive reads only the marker id and still returns the full notification", async () => {
  const h = unarchiveHarness({ marker: { id: 900, message: MARKER_MESSAGE, archivedAt: ARCHIVED_AT } });
  const response = await h.run();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ...h.archived, status: "Normal", archivedAt: null });
  const [archivedRead, markerRead] = h.calls.reads;
  assert.equal(archivedRead.select, undefined);
  assert.deepEqual(markerRead.select, { id: true });
  assert.deepEqual(h.calls.restored, [{
    where: {
      taskId: TASK_ID, userId: USER_ID, agentId: null, status: "Archive",
      archivedAt: ARCHIVED_AT, id: { not: 900 },
    },
    data: { status: "Normal", archivedAt: null },
  }]);
  assert.deepEqual(h.calls.removed, [{ where: { id: 900 } }]);
  assert.equal(h.broadcasts.length, 1);
});

test("undoing an archive without a marker restores every row and removes none", async () => {
  const h = unarchiveHarness({ marker: null });
  assert.equal((await h.run()).status, 200);
  assert.equal(h.calls.restored.length, 1);
  assert.equal("id" in h.calls.restored[0].where, false);
  assert.deepEqual(h.calls.removed, []);
});

function unseenHarness(row) {
  const calls = { reads: [], updates: [] };
  const { route } = loadNotificationRoute("mark-unseen", {
    notification: {
      findFirst: async (query) => { calls.reads.push(query); return project(row, query.select); },
      update: async (query) => { calls.updates.push(query); return { ...row, ...query.data }; },
    },
  });
  const run = () => route.GET(
    { headers: new Headers(), query: { taskId: String(TASK_ID) } },
    { userId: USER_ID },
  );
  return { calls, run };
}

for (const seen of [true, false]) {
  test(`toggling a task notification from seen=${seen} reads two fields and returns the full row`, async () => {
    const row = { id: 20, taskId: TASK_ID, userId: USER_ID, type: "Comment", status: "Normal", seen };
    const h = unseenHarness(row);
    const response = await h.run();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...row, seen: !seen });
    assert.deepEqual(h.calls.reads, [{
      where: { taskId: TASK_ID, userId: USER_ID, status: "Normal" },
      orderBy: { createdAt: "desc" },
      select: { id: true, seen: true },
    }]);
    assert.deepEqual(h.calls.updates, [{ where: { id: 20 }, data: { seen: !seen } }]);
  });
}

test("toggling a task without an active notification answers 404 and writes nothing", async () => {
  const h = unseenHarness(null);
  assert.equal((await h.run()).status, 404);
  assert.deepEqual(h.calls.updates, []);
});

function alertHarness({ deliveryIds, subscription, failing }) {
  const started = [];
  const published = [];
  const { promise: gate, resolve: release } = Promise.withResolvers();
  const gatedWrite = (name) => async () => {
    started.push(name);
    await gate;
    if (name === failing) throw new Error("write unavailable");
    return { id: name };
  };
  const tx = {
    $queryRaw: async () => [{ id: "manager" }],
    chatSession: { upsert: async () => ({ id: "session-1" }), update: gatedWrite("session") },
    chatMessage: {
      findUnique: async () => null,
      create: async () => ({ id: "message-1" }),
      update: gatedWrite("message"),
    },
    agentWebhookSubscription: { findUnique: async () => subscription },
  };
  const { deliverManagerAlert } = loadModule("src/lib/ai/chatAlerts/manager.ts", {
    "@/lib/agentWebhooks/outbox": {
      persistAgentRunTriggerWebhooks: async () => deliveryIds,
      publishAgentWebhookDeliveries: async (ids) => { published.push(ids); },
    },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: async () => {} },
    "@/lib/flags": { FEATURE_FLAG_OWNER_USER_ID: 6 },
  });
  const run = () => deliverManagerAlert({
    agent: { findFirst: async () => ({ id: "manager", userId: 6, runtimeType: "EXTERNAL" }) },
    $transaction: async (work) => work(tx),
  }, {
    id: "delivery-1", incidentId: "incident-1", environment: "production", kind: "error_rate", phase: "breach",
    happenedAt: ARCHIVED_AT, attemptCount: 1, requestCount: 20, errorCount: 2, p95Ms: 1000,
  });
  return { started, published, release, run };
}

for (const [label, deliveryIds, subscription, writes] of [
  ["a webhook alert starts the message and session writes together", ["webhook-1"], { active: true }, ["message", "session"]],
  ["a polling alert starts only the session write", [], null, ["session"]],
]) {
  test(`${label} and publishes after they finish`, async () => {
    const h = alertHarness({ deliveryIds, subscription });
    const pending = h.run();
    await nextTurn();
    assert.deepEqual([...h.started].sort(), writes);
    assert.deepEqual(h.published, []);
    h.release();
    await pending;
    assert.deepEqual(h.published, [deliveryIds]);
  });
}

for (const failing of ["message", "session"]) {
  test(`a webhook alert publishes nothing when the ${failing} write fails`, async () => {
    const h = alertHarness({ deliveryIds: ["webhook-1"], subscription: { active: true }, failing });
    h.release();
    await assert.rejects(h.run(), /write unavailable/);
    assert.deepEqual(h.published, []);
  });
}
