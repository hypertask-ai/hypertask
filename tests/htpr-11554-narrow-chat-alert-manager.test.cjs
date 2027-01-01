const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const ID_ONLY = { id: true };
const OWNER_ID = 6;
const MESSAGE_ID = "ai-chat-alert:delivery-1";
const DELIVERY = {
  id: "delivery-1", incidentId: "incident-1", environment: "production", kind: "error_rate", phase: "breach",
  happenedAt: new Date("2027-01-01T10:00:00.000Z"), attemptCount: 1, requestCount: 20, errorCount: 2, p95Ms: 1000,
};
const TEXT = "AI Chat error rate breached its threshold in production. Last 15 minutes: 20 requests, 2 errors, " +
  "p95 1.0s. Incident incident-1. Observed at 2027-01-01T10:00:00.000Z.";

function harness({ existing = null, deliveryIds = ["webhook-1"], subscription = { active: true } } = {}) {
  const writes = [];
  const events = [];
  const published = [];
  const broadcasts = [];
  const record = (name) => async (query) => {
    writes.push({ name, query });
    return { id: query.where?.id ?? query.data.id };
  };
  const tx = {
    $queryRaw: async () => [{ id: "manager" }],
    chatSession: { upsert: async () => ({ id: "session-1" }), update: record("chatSession.update") },
    chatMessage: {
      findUnique: async () => existing,
      create: record("chatMessage.create"),
      update: record("chatMessage.update"),
    },
    agentWebhookSubscription: { findUnique: async () => subscription },
  };
  const db = {
    agent: { findFirst: async () => ({ id: "manager", userId: OWNER_ID, runtimeType: "EXTERNAL" }) },
    $transaction: async (callback) => callback(tx),
  };
  const { deliverManagerAlert } = loadModule("src/lib/ai/chatAlerts/manager.ts", {
    "@/lib/agentWebhooks/outbox": {
      persistAgentRunTriggerWebhooks: async (_tx, event) => {
        events.push(event);
        return deliveryIds;
      },
      publishAgentWebhookDeliveries: async (ids) => { published.push(ids); },
    },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: async (...args) => { broadcasts.push(args); } },
    "@/lib/flags": { FEATURE_FLAG_OWNER_USER_ID: OWNER_ID },
  });
  return { deliver: () => deliverManagerAlert(db, DELIVERY), writes, events, published, broadcasts };
}

function assertCreate(write) {
  assert.deepEqual(write, {
    name: "chatMessage.create",
    query: {
      data: { id: MESSAGE_ID, sessionId: "session-1", role: "human", content: TEXT, isDelivered: false },
      select: ID_ONLY,
    },
  });
}

function assertSessionTouch(write, startedAt) {
  assert.equal(write.name, "chatSession.update");
  const { updatedAt } = write.query.data;
  assert.ok(updatedAt.getTime() >= startedAt && updatedAt.getTime() <= Date.now());
  assert.deepEqual(write.query, { where: { id: "session-1" }, data: { updatedAt }, select: ID_ONLY });
}

test("a webhook-backed alert returns only ids from all three writes", async () => {
  const startedAt = Date.now();
  const h = harness();
  await h.deliver();
  assert.equal(h.writes.length, 3);
  assertCreate(h.writes[0]);
  assert.deepEqual(h.writes[1], {
    name: "chatMessage.update",
    query: { where: { id: MESSAGE_ID }, data: { isDelivered: true }, select: ID_ONLY },
  });
  assertSessionTouch(h.writes[2], startedAt);
  assert.deepEqual(h.events[0].chat, {
    sessionId: "session-1", messageId: MESSAGE_ID, text: TEXT, userName: "AI Chat monitor",
  });
  assert.deepEqual(h.published, [["webhook-1"]]);
  assert.deepEqual(h.broadcasts, [["session-1", [OWNER_ID]]]);
});

test("a polling manager keeps the message undelivered and still touches the session", async () => {
  const startedAt = Date.now();
  const h = harness({ deliveryIds: [], subscription: null });
  await h.deliver();
  assert.equal(h.writes.length, 2);
  assertCreate(h.writes[0]);
  assertSessionTouch(h.writes[1], startedAt);
  assert.deepEqual(h.published, [[]]);
  assert.deepEqual(h.broadcasts, [["session-1", [OWNER_ID]]]);
});

test("a repeated alert writes nothing and broadcasts the session again", async () => {
  const h = harness({ existing: { id: MESSAGE_ID } });
  await h.deliver();
  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.events, []);
  assert.deepEqual(h.published, [[]]);
  assert.deepEqual(h.broadcasts, [["session-1", [OWNER_ID]]]);
});

test("an active webhook that rejects chat messages stops before later writes", async () => {
  const h = harness({ deliveryIds: [] });
  await assert.rejects(h.deliver(), /does not accept chat messages/);
  assert.equal(h.writes.length, 1);
  assertCreate(h.writes[0]);
  assert.deepEqual(h.published, []);
  assert.deepEqual(h.broadcasts, []);
});
