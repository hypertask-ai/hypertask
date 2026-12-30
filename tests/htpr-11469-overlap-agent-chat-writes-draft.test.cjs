const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = async () => { for (let turn = 0; turn < 20; turn++) await nextTurn(); };
const CREATED_AT = new Date("2026-12-30T10:00:00Z");
const SELECT = { draft: true, lastReadAt: true };
const stored = { draft: "hello", lastReadAt: CREATED_AT };
const access = {
  ensureChatParticipant: async () => {},
  loadUserAgentChatSession: async () => ({ ok: true, agentId: "agent-1", session: { id: "session-1", agent: { runtimeType: "EXTERNAL" } } }),
  sidebarChatProjectId: () => undefined,
};
const context = { params: Promise.resolve({ sessionId: "session-1" }) };
const request = (method, body) => new Request("https://example.invalid", { method, body: JSON.stringify(body) });

function messageFixture() {
  const gates = new Map();
  const args = {};
  const wait = (name) => (input) => {
    args[name] = input;
    return new Promise((resolve, reject) => gates.set(name, { resolve, reject }));
  };
  const state = { transaction: "open", published: 0 };
  const tx = {
    $queryRaw: async () => [{ heartbeatAt: null }],
    agentWebhookSubscription: { findUnique: async () => ({ active: true, events: ["chat.message"] }) },
    chatSession: { update: wait("session") },
    chatMessage: { create: wait("message"), update: async () => ({}) },
    chatSessionParticipant: { updateMany: wait("participant") },
  };
  const $transaction = async (run) => {
    try {
      const result = await run(tx);
      state.transaction = "committed";
      return result;
    } catch (error) {
      state.transaction = `rolled back: ${error.message}`;
      throw error;
    }
  };
  const { POST } = loadModule("src/app/api/agent-chat/[sessionId]/messages/route.ts", {
    "@/lib/prisma": { default: { $transaction, user: { findUnique: async () => ({ displayName: "Owner" }) } } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/auth/agentTeamScope": { resolveAgentTeamScope: async () => null },
    "@/lib/agents/chatAccess": access,
    "@/lib/agents/chatBrief": { buildAgentChatBrief: async () => null },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: async () => {} },
    "@/lib/agentWebhooks/outbox": {
      persistAgentRunTriggerWebhooks: (_tx, input) => wait("delivery")(input),
      publishAgentWebhookDeliveries: async () => { state.published += 1; },
    },
    "@/utils/controllers/projects/getAllIncludes": {},
  });
  const settle = async (name, outcome) => {
    if (outcome instanceof Error) gates.get(name).reject(outcome);
    else gates.get(name).resolve(outcome);
    await tick();
  };
  return { state, args, started: () => [...gates.keys()], settle, send: () => POST(request("POST", { text: "hi" }), context) };
}

const message = { id: "message-1", role: "human", content: "hi", createdAt: CREATED_AT };

test("sending a message overlaps each pair of transaction writes and drains them on rejection", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const failing of [null, "session", "message", "participant", "delivery"]) {
    const f = messageFixture();
    const outcome = (name, value) => (name === failing ? new Error(name) : value);
    const pending = f.send();
    await tick();
    assert.deepEqual(f.started(), ["session", "message"]);
    const first = failing === "message" ? ["message", "session"] : ["session", "message"];
    const second = failing === "delivery" ? ["delivery", "participant"] : ["participant", "delivery"];
    const values = { session: {}, message, participant: { count: 1 }, delivery: ["delivery-1"] };
    for (const pair of [first, second]) {
      await f.settle(pair[0], outcome(pair[0], values[pair[0]]));
      assert.equal(f.state.transaction, "open");
      assert.equal(f.started().length, pair === first ? 2 : 4);
      await f.settle(pair[1], outcome(pair[1], values[pair[1]]));
      if (pair.includes(failing)) break;
    }
    const response = await pending;
    assert.equal(response.status, failing ? 500 : 200);
    assert.equal(f.state.transaction, failing ? `rolled back: ${failing}` : "committed");
    assert.equal(f.state.published, failing ? 0 : 1);
    if (failing) continue;
    assert.deepEqual(f.args.participant.data, { draft: null, lastReadAt: CREATED_AT });
    assert.equal(f.args.delivery.chat.messageId, "message-1");
  }
});

async function patchParticipant(body, updatedRow) {
  const calls = [];
  const record = (method, result) => async (args) => { calls.push({ method, select: args.select }); return result; };
  const { PATCH } = loadModule("src/app/api/agent-chat/[sessionId]/participant/route.ts", {
    "@/lib/prisma": { default: { chatSessionParticipant: {
      update: record("update", updatedRow), updateManyAndReturn: record("updateManyAndReturn", []), findUnique: record("findUnique", stored),
    } } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/agents/chatAccess": access,
  });
  const response = await PATCH(request("PATCH", body), context);
  assert.deepEqual(await response.json(), { success: true, participant: { draft: "hello", lastReadAt: CREATED_AT.toISOString() } });
  for (const { select } of calls) assert.deepEqual(select, SELECT);
  return calls.map(({ method }) => method);
}

test("a draft-only save returns the updated row without rereading it", async () => {
  assert.deepEqual(await patchParticipant({ draft: "hello" }, stored), ["update"]);
});

test("a draft save with a newer read marker reuses the draft row and otherwise rereads", async () => {
  const body = { draft: "hello", read: true };
  assert.deepEqual(await patchParticipant(body, stored), ["update", "updateManyAndReturn"]);
  assert.deepEqual(await patchParticipant(body, undefined), ["update", "updateManyAndReturn", "findUnique"]);
});
