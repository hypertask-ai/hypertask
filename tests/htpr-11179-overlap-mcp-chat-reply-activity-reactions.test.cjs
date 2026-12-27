const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const flush = async () => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

function defer() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function post(body) {
  return new Request("https://app.hypertask.ai/api/mcp/fixture", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const context = { user: { id: 6 }, agentId: "agent-1", teamScope: null };
const routeWrapper = {
  wrapMcpRoute: (handler) => handler,
  checkMcpRouteRateLimit: async () => null,
  validateMcpRouteAuth: async () => context,
};
const fence = { TaskTeamScopeError: class extends Error {} };

function reactionRoute() {
  const agent = defer();
  const webhook = defer();
  const started = [];
  const webhookInputs = [];
  const persisted = [];
  const writes = [];
  const { POST } = loadModule("src/app/api/mcp/comments/[comment_id]/reactions/route.ts", {
    "@/lib/mcp/routeWrapper": routeWrapper,
    "@/lib/mcp/auth": {},
    "@/lib/mcp/agents/scopes": {},
    "@/lib/prisma": { default: {
      agent: { findUnique: () => { started.push("agent"); return agent.promise; } },
      $transaction: async (work) => { started.push("write"); return work({}); },
    } },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/mcp/tasks/resolveTask": {},
    "@/lib/mcp/comments/reactionHandler": { createCommentReactionHandler: (dependencies) => dependencies },
    "@/lib/mcp/comments/reactionLock": { lockCommentReactions: async () => {} },
    "@/lib/mcp/comments/reactionStore": { writeCommentReaction: async (_tx, write) => {
      writes.push(write);
      return { wasActive: !write.active, reaction: null, reactions: [] };
    } },
    "@/lib/mcp/comments/reactionResponse": { mapReactionWriteResult: (result) => result },
    "@/lib/mcp/comments/visibleReactionAgents": {},
    "@/lib/agentWebhooks/commentReaction": {
      prepareCommentReactionWebhook: (input) => { started.push("webhook"); webhookInputs.push(input); return webhook.promise; },
      persistCommentReactionWebhook: async (_tx, prepared) => { persisted.push(prepared); return []; },
    },
    "@/lib/agentWebhooks/outbox": { publishAgentWebhookDeliveries: async () => {} },
    "@/lib/realtime/server": {},
    "@/utils/controllers/notifications/creation-service/check-reminder_create-notification": { default: async () => {} },
    "@/utils/controllers/FCM": {},
  });
  const target = { commentId: 5, taskId: 42, projectId: 15, creatorId: 7, text: "Hello", taskUniqueIndex: 9 };
  const react = (active) => POST.setReaction(target, 6, "👍", active, context);
  return { react, agent, webhook, started, webhookInputs, persisted, writes };
}

test("adding a reaction overlaps the agent name and webhook reads before writing", async () => {
  const f = reactionRoute();
  const pending = f.react(true);
  await flush();
  assert.deepEqual(f.started, ["agent", "webhook"]);
  assert.deepEqual(f.webhookInputs, [
    { commentId: 5, reactorUserId: 6, reactorIsAgent: true, reactorAgentId: "agent-1", emoji: "👍", added: true },
  ]);
  const prepared = { agentId: "agent-2" };
  f.webhook.resolve(prepared);
  f.agent.resolve({ displayName: " Runner " });
  assert.equal((await pending).changed, true);
  assert.deepEqual(f.writes[0].agent, { id: "agent-1", displayName: "Runner" });
  assert.deepEqual(f.persisted, [prepared]);
});

test("removing a reaction skips the webhook read", async () => {
  const f = reactionRoute();
  f.agent.resolve({ displayName: "Runner" });
  assert.equal((await f.react(false)).changed, true);
  assert.deepEqual(f.started, ["agent", "write"]);
  assert.deepEqual(f.persisted, []);
});

function replyRoute() {
  const target = defer();
  const existing = defer();
  const started = [];
  const { POST } = loadModule("src/app/api/mcp/chat/sessions/[sessionId]/messages/route.ts", {
    "@/lib/agents/chatContentScope": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/mcp/tasks/agentMutationFence": fence,
    "@/lib/mcp/routeWrapper": routeWrapper,
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: async (_options, run) => run(async () => {}) },
    "@/lib/prisma": { default: { chatMessage: {
      findFirst: () => { started.push("target"); return target.promise; },
      findUnique: () => { started.push("existing"); return existing.promise; },
    } } },
    "@/lib/agentRuns/model": { AGENT_CHAT_SYSTEM_MESSAGES: [], isAgentChatSystemMessage: () => false },
    "@/lib/agents/chatBroadcast": {},
    "@/lib/agents/agentChatActivity": {},
    "@/lib/agents/chatActivityFeed": {},
    "@/lib/mcp/agents/scopes": {},
    "@/lib/mcp/tasks/services": {},
    "@/lib/agents/chatTicketProposal": {
      chatTicketProposalSelect: {},
      parseChatTicketProposal: () => ({ proposal: null, error: null }),
      serializeChatTicketProposal: () => null,
    },
    "@/lib/agents/chatAccess": { loadAgentTokenChatSession: async () => ({ ok: true, session: { id: "session-1", userId: 6 } }) },
    "@/lib/agents/chatContext": {},
  });
  const send = () => POST(post({ text: "Hi", replyToMessageId: "human-1" }), { params: Promise.resolve({ sessionId: "session-1" }) });
  return { send, target, existing, started };
}

const reply = (sessionId) => ({ id: "reply-1", sessionId, role: "assistant", content: "Hi", createdAt: new Date(0), ticketProposal: null });

test("chat reply overlaps its two lookups and replays the stored reply", async () => {
  const f = replyRoute();
  const pending = f.send();
  await flush();
  assert.deepEqual(f.started, ["target", "existing"]);
  f.existing.resolve(reply("session-1"));
  f.target.resolve({ id: "human-1" });
  const response = await pending;
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual([body.duplicate, body.message.id], [true, "reply-1"]);
});

test("a missing reply target is refused before a reply in another session", async () => {
  for (const [target, status, error] of [
    [null, 400, "replyToMessageId is not a user message in this session"],
    [{ id: "human-1" }, 409, "replyToMessageId already used by another session"],
  ]) {
    const f = replyRoute();
    f.target.resolve(target);
    f.existing.resolve(reply("session-2"));
    const response = await f.send();
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { success: false, error });
  }
});

function activityRoute({ created, found }) {
  const reads = [];
  const creates = [];
  const messages = [];
  const scope = { AND: [{ teamId: null }] };
  const { POST } = loadModule("src/app/api/mcp/chat/activity/route.ts", {
    "@/lib/mcp/tasks/agentMutationFence": fence,
    "@/lib/mcp/routeWrapper": routeWrapper,
    "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => scope },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: async () => {} },
    "@/lib/prisma": { default: {
      agent: { findFirst: async () => ({ id: "agent-1", userId: 6 }) },
      chatSession: {
        findFirst: async ({ where }) => { reads.push(where); return found[reads.length - 1] ?? null; },
        createManyAndReturn: async (query) => { creates.push(query); return created; },
        update: async () => ({}),
      },
      chatMessage: { createMany: async ({ data }) => { messages.push(...data); return { count: data.length }; } },
    } },
  });
  const send = () => POST(post({ text: "Quiet tick", clientMessageId: "20261227T190000Z" }));
  return { send, reads, creates, messages, scope };
}

test("activity writes to the session its insert returned without reading it again", async () => {
  const f = activityRoute({ created: [{ id: "created-1" }], found: [] });
  assert.equal((await f.send()).status, 200);
  assert.equal(f.reads.length, 1);
  assert.deepEqual(f.creates, [{ data: [{ userId: 6, agentId: "agent-1" }], skipDuplicates: true, select: { id: true } }]);
  assert.equal(f.messages[0].sessionId, "created-1");
});

test("activity rereads within its scope when the session already exists", async () => {
  const raced = activityRoute({ created: [], found: [null, { id: "raced-1" }] });
  assert.equal((await raced.send()).status, 200);
  assert.deepEqual(raced.reads[1], { userId: 6, agentId: "agent-1", ...raced.scope });
  assert.equal(raced.messages[0].sessionId, "raced-1");
  const hidden = activityRoute({ created: [], found: [] });
  const response = await hidden.send();
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { success: false, error: "Session not found" });
  assert.equal(hidden.messages.length, 0);
});
