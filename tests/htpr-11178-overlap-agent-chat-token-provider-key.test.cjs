const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

async function settle(started, expected) {
  for (let turn = 0; turn < 100 && started.length < expected; turn++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}
const session = { getSessionUser: async () => ({ userId: 6 }) };

function gate() {
  const started = [];
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const wait = (name, value) => async () => {
    started.push(name);
    await opened;
    if (value instanceof Error) throw value;
    return value;
  };
  return { started, open, wait };
}

function chatRoute({ participant = null, brief = { currentTicket: null } } = {}) {
  const g = gate();
  const events = [];
  const tx = {
    $queryRaw: async () => [{ heartbeatAt: new Date() }],
    agentWebhookSubscription: { findUnique: async () => ({ active: true, events: ["chat.message"] }) },
    chatSession: { update: async () => ({}) },
    chatMessage: {
      create: async ({ data }) => ({ id: "message-1", createdAt: new Date(0), ...data }),
      update: async () => ({}),
    },
    chatSessionParticipant: { updateMany: async () => ({ count: 1 }) },
  };
  const { POST } = loadModule("src/app/api/agent-chat/[sessionId]/messages/route.ts", {
    "@/lib/prisma": { default: {
      user: { findUnique: g.wait("sender", { displayName: "Owner" }) },
      $transaction: async (run) => { g.started.push("transaction"); return run(tx); },
    } },
    "@/lib/auth/getSessionUser": session,
    "@/lib/auth/agentTeamScope": {},
    "@/lib/agents/chatAccess": {
      sidebarChatProjectId: () => undefined,
      ensureChatParticipant: g.wait("participant", participant),
      loadUserAgentChatSession: async () => ({
        ok: true, agentId: "agent-1", session: { id: "session-1", agent: { runtimeType: "EXTERNAL" } },
      }),
    },
    "@/lib/agents/chatBrief": { buildAgentChatBrief: g.wait("brief", brief) },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: async () => {} },
    "@/lib/agentWebhooks/outbox": {
      persistAgentRunTriggerWebhooks: async (_tx, event) => { events.push(event); return ["delivery-1"]; },
      publishAgentWebhookDeliveries: async () => {},
    },
    "@/utils/controllers/projects/getAllIncludes": {},
  });
  const send = () => POST(
    new NextRequest("https://fixture.invalid/api/agent-chat/session-1/messages", {
      method: "POST", body: JSON.stringify({ text: "hello" }),
    }),
    { params: Promise.resolve({ sessionId: "session-1" }) },
  );
  return { ...g, events, send };
}

test("agent chat send overlaps its three reads before the message transaction", async () => {
  const brief = { currentTicket: null };
  const f = chatRoute({ brief });
  const pending = f.send();
  await settle(f.started, 3);
  assert.deepEqual([...f.started].sort(), ["brief", "participant", "sender"]);
  f.open();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal((await response.json()).message.content, "hello");
  assert.equal(f.started.at(-1), "transaction");
  assert.equal(f.events[0].agentBrief, brief);
  assert.equal(f.events[0].actor.displayName, "Owner");
});

test("a failed brief is logged and the message still sends without it", async (t) => {
  const failure = new Error("brief failed");
  const log = t.mock.method(console, "error", () => {});
  const f = chatRoute({ brief: failure });
  f.open();
  const response = await f.send();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).delivered, true);
  assert.equal("agentBrief" in f.events[0], false);
  assert.deepEqual(log.mock.calls.map((call) => call.arguments), [
    ["Failed to enrich Agent Chat with work context", failure],
  ]);
});

test("a failed participant write still fails the send before any message is stored", async (t) => {
  t.mock.method(console, "error", () => {});
  const f = chatRoute({ participant: new Error("participant failed") });
  f.open();
  const response = await f.send();
  assert.equal(response.status, 500);
  assert.equal(f.started.includes("transaction"), false);
});

function tokenRoute({ agent = null, user = null, count = 1 } = {}) {
  const g = gate();
  const updates = [];
  const route = loadModule("src/app/api/agents/[agentId]/mcp-token/route.ts", {
    "@/lib/prisma": { default: {
      agent: {
        findFirst: g.wait("agent", agent),
        updateMany: async (query) => { updates.push(query); return { count }; },
      },
      user: { findUnique: g.wait("user", user) },
    } },
    "@/lib/auth/getSessionUser": session,
    "@/lib/auth/agentTeamScope": { resolveAgentTeamScope: async () => null },
    "@/lib/mcp/auth": {
      agentTokenCredentialFields: (token) => ({ mcpTokenHash: token }),
      createMcpToken: () => "fixture-token",
    },
  });
  const call = (method) => route[method](
    new NextRequest("https://fixture.invalid/api/agents/agent-1/mcp-token", { method }),
    { params: Promise.resolve({ agentId: "agent-1" }) },
  );
  return { ...g, updates, call };
}

test("token creation overlaps the agent and user reads", async () => {
  const f = tokenRoute({ agent: { id: "agent-1", runtimeGeneration: 4 }, user: { email: "qa@example.invalid" } });
  const pending = f.call("POST");
  await settle(f.started, 2);
  assert.deepEqual([...f.started].sort(), ["agent", "user"]);
  f.open();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, token: "fixture-token" });
});

for (const [name, options, error] of [
  ["a missing agent wins over a missing user", {}, "Agent not found"],
  ["a missing user is still reported", { agent: { id: "agent-1" } }, "User not found"],
]) {
  test(`token creation: ${name}`, async () => {
    const f = tokenRoute(options);
    f.open();
    const response = await f.call("POST");
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { success: false, error });
    assert.equal(f.updates.length, 0);
  });
}

test("token revoke is one owner-scoped write", async () => {
  const f = tokenRoute();
  const response = await f.call("DELETE");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true });
  assert.deepEqual(f.started, []);
  assert.deepEqual(f.updates, [{
    where: { id: "agent-1", userId: 6, revokedAt: null },
    data: { mcpTokenHash: null, mcpTokenExpiresAt: null, runtimeGeneration: { increment: 1 } },
  }]);
});

test("token revoke returns 404 when no owned active agent matches", async () => {
  const response = await tokenRoute({ count: 0 }).call("DELETE");
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { success: false, error: "Agent not found" });
});

function providerKeys() {
  const lookups = [];
  const keyReads = [];
  const { GET } = loadModule("src/app/api/agents/[agentId]/provider-key/route.ts", {
    "@/lib/prisma": { default: {
      agent: { findMany: async (query) => {
        lookups.push(query);
        return [{ id: "agent-1", displayName: "Runner", createdAt: new Date(0) }];
      } },
      agentByokApiKey: { findMany: async (query) => { keyReads.push(query); return []; } },
    } },
    "@/lib/auth/getSessionUser": session,
    "@/lib/auth/cookieIdentity": { verifyCookieIdentity: async () => ({ status: "absent" }) },
    "@/lib/auth/session": { SESSION_COOKIE: "fixture-session" },
    "@/lib/crypto/byokCipher": {},
    "@/lib/agents/visibility": {},
  });
  const get = (agentId) => GET(
    new NextRequest("https://fixture.invalid/api/agents/ref/provider-key"),
    { params: Promise.resolve({ agentId }) },
  );
  return { get, lookups, keyReads };
}

test("provider keys load after a single ownership lookup", async () => {
  const f = providerKeys();
  const response = await f.get("runner");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, keys: [] });
  assert.deepEqual(f.lookups.map((query) => query.where), [{ userId: 6 }]);
  assert.deepEqual(f.keyReads.map((query) => query.where), [{ agentId: "agent-1" }]);
});

test("provider keys stay hidden for an agent the user does not own", async () => {
  const f = providerKeys();
  const response = await f.get("someone-elses-agent");
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { success: false, error: "Agent does not exist" });
  assert.equal(f.keyReads.length, 0);
});
