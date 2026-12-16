const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const defer = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("comment read receipts skip userSetting queries when only the viewer is seen", async () => {
  let settingQueries = 0;
  const prisma = { userSetting: { findMany: async () => { settingQueries += 1; return [{ userId: 6, shareReadReceipts: true }, { userId: 7, shareReadReceipts: false }]; } } };
  const { filterCommentReadReceipts } = load("src/utils/controllers/comments/readReceipts.ts", { "@/lib/prisma": { default: prisma } });

  assert.deepEqual(await filterCommentReadReceipts([], 6), []);
  assert.deepEqual(
    await filterCommentReadReceipts([{ id: 1, seen: [6] }, { id: 2, seen: null }], 6),
    [{ id: 1, seen: [6] }, { id: 2, seen: [] }],
  );
  assert.equal(settingQueries, 0);
  assert.deepEqual(await filterCommentReadReceipts([{ id: 1, seen: [6, 7] }], 6, undefined), [{ id: 1, seen: [6] }]);
  assert.equal(settingQueries, 1);
});

test("task agent run activity list joins run relations", async () => {
  const calls = [];
  const prisma = { agentRunActivity: { findMany: async (args) => { calls.push(args); return []; } } };
  const { listTaskAgentRunActivities } = load("src/lib/agentRuns/service.ts", {
    "@prisma/client": { AgentRunActivityType: { RESPONSE: "RESPONSE" }, Status: { Deleted: "Deleted" } },
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/tasks/agentMutationFence": {}, "@/lib/auth/agentScope": { agentScopeEnforced: async () => false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => ({}) }, "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/lib/agentWebhooks/outbox": {}, "@/lib/agentStatus/boardRefresh": {}, "@/lib/agents/chatBroadcast": {}, "@/lib/mcp/auth": { validateMcpAuth: async () => null },
    "./model": { serializeAgentRunActivity: (activity) => activity }, "./persistence": {}, "./chatTurn": {},
    "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (value) => value }, "@/lib/realtime/server": {}, "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  });
  assert.deepEqual(await listTaskAgentRunActivities(6, 42), []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].relationLoadStrategy, "join");
});

test("agent chat route starts subscription early and joins chat relations in parallel", async () => {
  const calls = [];
  const order = [];
  const turn = defer();
  const messages = defer();
  const activity = defer();
  const participant = defer();
  const prisma = {
    chatMessage: { findMany: (args) => { calls.push(["messages", args]); order.push("messages"); return messages.promise; }, count: async () => 0 },
    chatSessionParticipant: { findMany: async (args) => { calls.push(["participants", args]); return []; } },
    agentWebhookSubscription: { findUnique: () => ({ then: (resolve, reject) => { order.push("subscription"); return Promise.resolve({ active: true, events: ["chat.message"] }).then(resolve, reject); } }) },
  };
  const route = load("src/app/api/agent-chat/[sessionId]/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/agents/chatAccess": {
      ensureChatParticipant: () => { order.push("participant"); return participant.promise; },
      loadUserAgentChatSession: async () => ({ ok: true, agentId: "agent-1", session: { id: "session-1", agentId: "agent-1", agent: { heartbeatAt: null } }, sharedConversationEnabled: true }),
      sidebarChatProjectId: () => undefined,
    },
    "@/lib/agents/agentChatActivity": { listAgentChatActivity: () => { order.push("activity"); return activity.promise; } },
    "@/lib/flags": stubFlags({ "htpr-7742-agent-chat-all": false }),
    "@/lib/agents/chatTicketProposal": { chatTicketProposalSelect: {}, serializeChatTicketProposal: () => null },
    "@/lib/agentRuns/model": { AGENT_CHAT_PARKED_MESSAGE: "parked", isAgentChatSystemMessage: () => false },
    "@/lib/agentRuns/service": { readAgentChatTurn: async () => { order.push("turn"); await turn.promise; } },
    "@/lib/agents/chatAvailability": { agentChatDeliveryMode: () => "polling" },
    "@/lib/flags/definitions/htpr-7742-agent-chat-all": { HTPR_7742_AGENT_CHAT_ALL_FLAG: "htpr-7742-agent-chat-all" },
  });

  const pending = route.GET(new Request("https://app.hypertask.ai/api/agent-chat/session-1"), { params: Promise.resolve({ sessionId: "session-1" }) });
  await flush();
  assert.deepEqual(order.slice(0, 2), ["subscription", "turn"]);
  turn.resolve();
  await flush();
  assert.deepEqual(order.slice(2, 5), ["messages", "activity", "participant"]);
  messages.resolve([]);
  activity.resolve([]);
  participant.resolve({ draft: null, lastReadAt: new Date(), joinedAt: new Date() });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(calls.find(([name]) => name === "messages")[1].relationLoadStrategy, "join");
  assert.equal(calls.find(([name]) => name === "participants")[1].relationLoadStrategy, "join");
});

test("mcp transcript reads use a slim select and parallelize readable context and activity", async () => {
  const calls = [];
  const order = [];
  const readable = defer();
  const activity = defer();
  const prisma = {
    chatMessage: {
      findMany: async (args) => {
        calls.push(args);
        return [
          { id: "m2", role: "human", content: "What are you doing?", context: null, createdAt: new Date() },
          { id: "m1", role: "assistant", content: "idle", context: null, createdAt: new Date() },
        ];
      },
    },
  };
  const route = load("src/app/api/mcp/chat/sessions/[sessionId]/messages/route.ts", {
    "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => ({}) },
    "@/lib/mcp/tasks/agentMutationFence": { TaskTeamScopeError: class extends Error {} },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ({ agentId: "agent-1", teamScope: null, user: { id: 6 } }) },
    "@/lib/prisma": { default: prisma },
    "@/lib/agentRuns/model": { AGENT_CHAT_SYSTEM_MESSAGES: [], isAgentChatSystemMessage: () => false },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: async () => {} },
    "@/lib/agents/agentChatActivity": { listAgentChatActivity: () => { order.push("activity"); return activity.promise; } },
    "@/lib/agents/chatActivityFeed": { activityContextMessages: () => [], asksForAgentActivity: (content) => content.includes("doing") },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/tasks/services": { getSectionForTask: async () => ({}), validateProjectAccess: async () => ({}) },
    "@/lib/agents/chatTicketProposal": { chatTicketProposalSelect: {}, parseChatTicketProposal: () => ({ error: null }), serializeChatTicketProposal: () => null },
    "@/lib/agents/chatAccess": { loadAgentTokenChatSession: async () => ({ ok: true, session: { id: "session-1", userId: 6, user: { displayName: "Valentin" } } }) },
    "@/lib/agents/chatContext": { agentChatContextPayload: (text) => ({ text }), readableAgentChatContextIds: () => { order.push("readable"); return readable.promise; } },
  });

  const pending = route.GET(new Request("https://app.hypertask.ai/api/mcp/chat/sessions/session-1/messages"), { params: Promise.resolve({ sessionId: "session-1" }) });
  await flush();
  assert.deepEqual(order, ["readable", "activity"]);
  readable.resolve(new Set(["m1", "m2"]));
  activity.resolve([]);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(calls[0].select, { id: true, role: true, content: true, context: true, createdAt: true });
});
