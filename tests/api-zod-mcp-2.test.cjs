const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const ScopeError = class TaskTeamScopeError extends Error {};
const OutOfRange = class TaskIdentifierOutOfRangeError extends Error {
  constructor(field) { super(`${field} is too large; ids go up to 2147483647`); }
};
const resolver = { calls: 0 };
const AGENT = { user: { id: 6 }, agentId: "agent-1", teamScope: null };
const ROUTE_WRAPPER = {
  wrapMcpRoute: (handler) => handler,
  checkMcpRouteRateLimit: async () => null,
  validateMcpRouteAuth: async () => AGENT,
};
const resolveTask = {
  TaskIdentifierOutOfRangeError: OutOfRange,
  findTaskByIdentifier: async () => {
    resolver.calls += 1;
    return null;
  },
  taskIdentifierErrorResponse: (error) =>
    error instanceof OutOfRange ? Response.json({ success: false, error: error.message, code: "invalid_field" }, { status: 400 }) : null,
};

async function send(handler, url, body, params) {
  const request = new Request(url, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
  const response = await handler(request, params);
  return { status: response.status, body: await response.json() };
}

async function rejectsWith(handler, url, cases, params) {
  for (const [body, error] of cases) {
    const result = await send(handler, url, body, params);
    assert.equal(`${result.status} ${result.body.error}`, `400 ${error}`, JSON.stringify(body));
  }
}

test("run activity create keeps valid payloads and refuses non-object bodies", async () => {
  const created = [];
  const url = "https://app.hypertask.ai/api/mcp/agents/runs/run-1/activities";
  const params = { params: Promise.resolve({ id: "run-1" }) };
  const routes = loadModule("src/app/api/mcp/agents/runs/[id]/activities/route.ts", {
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/lib/mcp/tasks/agentMutationFence": { TaskTeamScopeError: ScopeError },
    "@/lib/mcp/auth": { checkMcpRateLimit: async () => null },
    "@/lib/mcp/idempotency/idempotencyStore": { normalizeIdempotencyKey: (key) => key },
    "@/lib/agentRuns/service": {
      authenticateAgentRunRequest: async () => ({ userId: 985, agentId: "agent-1", source: "agent" }),
      createAgentRunActivity: async (caller, runId, input) => {
        created.push([runId, input]);
        return { activity: { id: "activity-1" }, duplicate: false };
      },
    },
  });
  const ok = await send(routes.POST, url, { type: "thought", text: " Working " }, params);
  assert.equal(ok.status, 200);
  assert.deepEqual(created, [["run-1", { type: "THOUGHT", text: "Working", link: null, options: null, replyToMessageId: null }]]);
  await rejectsWith(routes.POST, url, [
    ["null", "request body must be an object"],
    [{ type: "thought", text: "Working", nope: 1 }, "unknown field: nope"],
  ], params);
});

test("chat activity checks text before clientMessageId and keeps both messages", async () => {
  const url = "https://app.hypertask.ai/api/mcp/chat/activity";
  const routes = loadModule("src/app/api/mcp/chat/activity/route.ts", {
    "@/lib/mcp/routeWrapper": ROUTE_WRAPPER,
    "@/lib/mcp/tasks/agentMutationFence": { TaskTeamScopeError: ScopeError },
    "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => ({}) },
    "@/lib/agents/chatBroadcast": { broadcastChatSession: async () => {} },
    "@/lib/prisma": {
      default: {
        agent: { findFirst: async () => ({ id: "agent-1", userId: 6 }) },
        chatSession: { findFirst: async () => ({ id: "session-1" }), createMany: async () => ({ count: 0 }), update: async () => ({}) },
        chatMessage: { createMany: async () => ({ count: 1 }), findUnique: async () => null },
      },
    },
  });
  const ok = await send(routes.POST, url, { text: " patching ", clientMessageId: "loop-1234" });
  assert.deepEqual(ok, { status: 200, body: { success: true, duplicate: false } });
  await rejectsWith(routes.POST, url, [
    [{ text: "", clientMessageId: "x" }, "text must be 1 to 2000 characters"],
    [{ text: "hi", clientMessageId: "short" }, "clientMessageId must be 8 to 64 letters, digits, dashes or underscores"],
  ]);
});

test("room reply keeps the service messages and passes valid payloads through", async () => {
  const replies = [];
  const url = "https://app.hypertask.ai/api/mcp/chat/rooms/room-1/messages";
  const params = { params: Promise.resolve({ roomId: "room-1" }) };
  const routes = loadModule("src/app/api/mcp/chat/rooms/[roomId]/messages/route.ts", {
    "@/lib/mcp/routeWrapper": ROUTE_WRAPPER,
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/agents/roomAccess": { loadAgentTokenRoom: async () => ({ id: "room-1" }) },
    "@/lib/agents/roomService": {
      AGENT_ROOM_MAX_MESSAGE_LENGTH: 8000,
      AgentRoomError: class AgentRoomError extends Error {},
      createAgentRoomReply: async (input) => {
        replies.push(input);
        return { message: { id: "message-1" } };
      },
    },
  });
  const ok = await send(routes.POST, url, { text: "hi", replyToMessageId: "message-0", ticketNumber: 7 }, params);
  assert.deepEqual(ok, { status: 200, body: { success: true, message: { id: "message-1" } } });
  assert.deepEqual(replies, [{ roomId: "room-1", agentId: "agent-1", principal: { userId: 6, agentId: "agent-1", teamScope: null }, text: "hi", replyToMessageId: "message-0", ticketNumber: null }]);
  await rejectsWith(routes.POST, url, [
    [{ replyToMessageId: "message-0" }, "text must be 1 to 8000 characters"],
    [{ text: "hi" }, "replyToMessageId is required"],
  ], params);
});

test("task escalate validates ids, reason and summary before any lookup", async () => {
  resolver.calls = 0;
  const url = "https://app.hypertask.ai/api/mcp/tasks/escalate";
  const routes = loadModule("src/app/api/mcp/tasks/escalate/route.ts", {
    "@/lib/mcp/routeWrapper": ROUTE_WRAPPER,
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/tasks/agentMutationFence": { TaskTeamScopeError: ScopeError },
    "@/lib/agents/writing": { AgentWritingError: class AgentWritingError extends Error {}, agentWritingDetails: () => ({}) },
    "@/lib/mcp/tasks/resolveTask": resolveTask,
    "@/utils/controllers/projects/getAllIncludes": {
      projectContentAccessWhere: () => ({}),
      getProjectWhere: () => ({}),
      intersectProjectTeamScope: (where) => where,
    },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async () => ({ id: 1 }) },
    "@/lib/prisma": { default: {} },
  });
  await rejectsWith(routes.POST, url, [
    [{}, "Provide task_id or ticket_number"],
    [{ task_id: 5 }, "reason is required"],
    [{ task_id: 5, reason: "x".repeat(2001) }, "reason may be at most 2000 characters"],
    [{ task_id: 5, reason: "ok", attempts_summary: 7 }, "attempts_summary must be a string"],
    [{ task_id: 5, reason: "ok", attempts_summary: "x".repeat(5001) }, "attempts_summary may be at most 5000 characters"],
    ["not json", "Request body must be valid JSON"],
    ["[]", "Request body must be a JSON object"],
  ]);
  const oversized = await send(routes.POST, url, { task_id: 3000000000, reason: "ok" });
  assert.equal(oversized.body.code, "invalid_field");
  assert.match(oversized.body.error, /task_id is too large/);
  assert.equal(resolver.calls, 0);
  assert.equal((await send(routes.POST, url, { ticket_number: "DUP-7", reason: "Need help" })).status, 404);
});

test("lease release validates task_id and lease_token with the legacy responses", async () => {
  resolver.calls = 0;
  const url = "https://app.hypertask.ai/api/mcp/tasks/lease/release";
  const routes = loadModule("src/app/api/mcp/tasks/lease/release/route.ts", {
    "@/lib/mcp/routeWrapper": ROUTE_WRAPPER,
    "@/lib/mcp/tasks/agentMutationFence": { TaskTeamScopeError: ScopeError, lockTaskTeamScope: async () => {} },
    "@/lib/mcp/tasks/resolveTask": resolveTask,
    "@/lib/prisma": { default: {} },
  });
  await rejectsWith(routes.POST, url, [
    [{}, "task_id must be a positive integer"],
    [{ task_id: 5, lease_token: "nope" }, "lease_token must be a UUID"],
    [{ task_id: 5, lease_token: null }, "lease_token must be a UUID"],
    ["not json", "Request body must be valid JSON"],
    ["[]", "Request body must be a JSON object"],
  ]);
  const oversized = await send(routes.POST, url, { task_id: 3000000000 });
  assert.equal(oversized.body.code, "invalid_field");
  assert.match(oversized.body.error, /task_id is too large/);
  assert.equal(resolver.calls, 0);
  const valid = await send(routes.POST, url, { task_id: 5, lease_token: "11111111-1111-4111-8111-111111111111" });
  assert.equal(valid.status, 404);
});
