const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const flush = () => new Promise((resolve) => setImmediate(resolve));
const readAt = new Date("2026-12-29T10:00:00Z");
const joinedAt = new Date("2026-12-28T10:00:00Z");

function harness({ turnError } = {}) {
  const events = [];
  const counts = [];
  const rows = [{ id: "m1", role: "human", content: "Hello", context: null, createdAt: readAt }];
  const turn = Promise.withResolvers();
  const participant = Promise.withResolvers();
  const record = (name, value) => { events.push(name); return value; };
  const prisma = {
    chatMessage: {
      findFirst: async ({ where }) => record("cursor", where.id === "m1" ? { id: "m1" } : null),
      findMany: async () => record("messages", [...rows].reverse()),
      count: async (args) => { counts.push(args); return record("unread", 3); },
    },
    chatSessionParticipant: {
      findMany: async () => record("participants", [{ userId: 6, joinedAt, user: { displayName: "Viewer", email: "viewer@example.com" } }]),
    },
    agentWebhookSubscription: { findUnique: async () => record("subscription", { active: true, events: ["chat.message"] }) },
  };
  const route = load("src/app/api/agent-chat/[sessionId]/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/agents/chatAccess": {
      ensureChatParticipant: () => record("participant", participant.promise),
      loadUserAgentChatSession: async () => ({
        ok: true,
        agentId: "agent-1",
        session: { id: "session-1", agentId: "agent-1", agent: { heartbeatAt: null } },
        sharedConversationEnabled: true,
      }),
      sidebarChatProjectId: () => undefined,
    },
    "@/lib/agents/agentChatActivity": { listAgentChatActivity: async () => record("activity", []) },
    "@/lib/agents/chatTicketProposal": { chatTicketProposalSelect: {}, serializeChatTicketProposal: () => null },
    "@/lib/agentRuns/model": { AGENT_CHAT_PARKED_MESSAGE: "parked", isAgentChatSystemMessage: (message) => message.content === "timeout" },
    "@/lib/agentRuns/service": {
      readAgentChatTurn: async () => {
        events.push("turn");
        await turn.promise;
        if (turnError) throw turnError;
        rows.push({ id: "m2", role: "assistant", content: "timeout", context: null, createdAt: readAt });
        events.push("turn-finished");
      },
    },
    "@/lib/agents/chatAvailability": { agentChatDeliveryMode: () => "webhook" },
  });
  const get = (query = "") => route.GET(
    new Request(`https://app.hypertask.ai/api/agent-chat/session-1${query}`),
    { params: Promise.resolve({ sessionId: "session-1" }) },
  );
  return { events, counts, turn, participant, get };
}

test("participant setup overlaps the turn while history waits for its timeout marker", async () => {
  const { events, counts, turn, participant, get } = harness();
  const pending = get();
  await flush();
  assert.deepEqual(events, ["subscription", "turn", "participant"]);
  participant.resolve({ draft: "Draft", lastReadAt: readAt, joinedAt });
  await flush();
  assert.deepEqual(events, ["subscription", "turn", "participant", "participants"]);
  turn.resolve();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(events[4], "turn-finished");
  assert.deepEqual(events.slice(5).sort(), ["activity", "messages", "unread"]);
  assert.deepEqual(counts[0].where.createdAt, { gt: readAt });
  assert.deepEqual(await response.json(), {
    success: true,
    session: { id: "session-1", agentId: "agent-1" },
    messages: [
      { id: "m1", role: "human", content: "Hello", createdAt: readAt.toISOString(), proposal: null },
      { id: "m2", role: "system", content: "timeout", createdAt: readAt.toISOString(), proposal: null },
    ],
    activity: [],
    hasMore: false,
    nextBefore: null,
    awaiting: false,
    viewer: { draft: "Draft", unreadCount: 3 },
    participants: [{ userId: 6, displayName: "Viewer", joinedAt: joinedAt.toISOString() }],
    sharedConversationEnabled: true,
    chatEnabled: true,
    deliveryMode: "webhook",
  });
});

test("a failed turn still returns history", async () => {
  const { turn, participant, get } = harness({ turnError: new Error("turn failed") });
  participant.resolve({ draft: null, lastReadAt: null, joinedAt });
  turn.resolve();
  const response = await get();
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).messages.map(({ id }) => id), ["m1"]);
});

test("an early participant failure keeps the existing error response", async () => {
  const { turn, participant, get } = harness();
  const pending = get();
  participant.reject(new Error("participant failed"));
  await flush();
  turn.resolve();
  const response = await pending;
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { success: false, error: "Failed to load agent chat session" });
});

test("older pages skip viewer setup and invalid cursors start no overlapped work", async () => {
  const older = harness();
  older.turn.resolve();
  const body = await (await older.get("?before=m1")).json();
  assert.deepEqual([body.viewer, body.participants, body.activity], [null, null, null]);
  assert.deepEqual(older.events, ["cursor", "subscription", "turn", "turn-finished", "messages"]);

  const invalid = harness();
  assert.equal((await invalid.get("?before=missing")).status, 400);
  assert.deepEqual(invalid.events, ["cursor"]);
});
