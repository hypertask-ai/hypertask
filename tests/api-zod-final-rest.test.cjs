const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const response = {
  json: (body, options) => ({ status: options?.status ?? 200, body }),
};

const user = { id: 6, accountId: "acc-1" };
const teamWithBilling = {
  googleAccount: null,
  googleAccountId: null,
  stripe_customer_id: "cus_1",
};

function billingRoute() {
  const state = { user, team: null, access: true, accessArgs: null, updates: [] };

  const route = load("src/app/api/settings/billing/route.ts", {
    "next/server": { NextResponse: response },
    "@/utils": { emailPattern: /[\w.-]+@[\w.-]+\.[A-Za-z]{2,}$/g },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => state.user },
    "@/lib/prisma": { default: { team: { findUnique: async () => state.team } } },
    "@/lib/subscription": {
      getCustomer: async () => ({ email: "owner@example.com" }),
      getInvoices: async () => [],
      getUpcomingInvoice: async () => null,
      stripe: {
        customers: {
          update: async (id, data) => {
            state.updates.push({ id, data });
          },
        },
      },
    },
    "@/utils/controllers/teams/hasTeamOwnerOrProjectAdminAccess": {
      default: async (...args) => {
        state.accessArgs = args;
        return state.access;
      },
    },
  });

  return { route, state };
}

const billing = billingRoute();

function billingPost(body) {
  return billing.route.POST(
    new Request("https://app.hypertask.ai/api/settings/billing", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

test.beforeEach(() => {
  billing.state.user = user;
  billing.state.team = null;
  billing.state.access = true;
  billing.state.accessArgs = null;
  billing.state.updates = [];
});

test("billing keeps authentication ahead of body parsing", async () => {
  billing.state.user = null;
  const res = await billingPost("{not json");
  assert.deepEqual([res.status, res.body], [401, { message: "Unauthorized" }]);
});

test("billing still answers an unreadable body with Invalid request", async () => {
  const res = await billingPost("{not json");
  assert.deepEqual([res.status, res.body], [400, { message: "Invalid request" }]);
});

test("billing needs a string teamId before it checks the email", async () => {
  for (const body of [{ billingEmail: "owner@example.com" }, { teamId: 5, billingEmail: "owner@example.com" }]) {
    const res = await billingPost(body);
    assert.deepEqual([res.status, res.body], [400, { message: "teamId required" }]);
  }
});

test("billing still refuses a malformed email", async () => {
  const res = await billingPost({ teamId: "team-1", billingEmail: "nope" });
  assert.deepEqual([res.status, res.body], [400, { message: "Invalid email address" }]);
});

test("billing saves the trimmed email and passes projectId as a string", async () => {
  billing.state.team = teamWithBilling;
  const res = await billingPost({
    teamId: " team-1 ",
    projectId: 15,
    billingEmail: " owner@example.com ",
  });
  assert.deepEqual([res.status, res.body], [200, { billingEmail: "owner@example.com" }]);
  assert.deepEqual(billing.state.updates, [{ id: "cus_1", data: { email: "owner@example.com" } }]);
  assert.equal(billing.state.accessArgs[3], "team-1");
  assert.equal(billing.state.accessArgs[4], "15");
});

test("billing keeps the board-admin refusal for a team member", async () => {
  billing.state.team = teamWithBilling;
  billing.state.access = false;
  const res = await billingPost({ teamId: "team-1", billingEmail: "owner@example.com" });
  assert.deepEqual([res.status, res.body], [
    403,
    { message: "Only the team owner or a board admin can update billing" },
  ]);
});

const smoke = load("src/app/api/ops/core-actions-smoke/route.ts", {
  "next/server": { NextResponse: response },
  "@/lib/mcp/auth": {
    checkMcpRateLimit: async () => null,
    validateMcpAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
  },
  "@/lib/prisma": {
    default: {
      user: { findUnique: async () => null },
      project: { findFirst: async () => null },
      task: { findFirst: async () => null },
    },
  },
  "@/lib/productionSmoke/lock": {
    CoreSmokeLockUnavailableError: class CoreSmokeLockUnavailableError extends Error {},
    CoreSmokeRunDeadlineError: class CoreSmokeRunDeadlineError extends Error {},
    withCoreSmokeLock: async () => {
      throw new Error("the lock is not reached by these fixtures");
    },
  },
  "@/lib/flags": { isFeatureEnabled: async () => false },
  "@/lib/flags/definitions/htpr-9897-prune-smoke-fixture": {
    HTPR_9897_PRUNE_SMOKE_FIXTURE_FLAG: "htpr-9897-prune-smoke-fixture",
  },
  "@/lib/productionSmoke/pruneFixture": { pruneCoreSmokeFixture: async () => null },
  "@/lib/auth/session": { SESSION_COOKIE: "session", signSession: () => "signed" },
  "@/lib/productionSmoke/quietEmail": { silenceCoreSmokeEmail: async () => null },
});

function smokePost(body) {
  return smoke.POST({
    url: "https://app.hypertask.ai/api/ops/core-actions-smoke",
    json: async () => {
      if (typeof body === "string") JSON.parse(body);
      return body;
    },
  });
}

const smokeFixture = {
  projectId: 71,
  taskId: 81,
  baseSectionId: 91,
  altSectionId: 92,
  agentId: "00000000-0000-4000-8000-000000000001",
  runId: "smoke-2026-01-01T00:00:00Z",
};

const invalidFixture = { success: false, error: "Invalid fixture configuration" };
const invalidJson = { success: false, error: "Invalid JSON body" };

test("the smoke route lets a well-formed fixture reach the board match", async () => {
  const res = await smokePost(smokeFixture);
  assert.deepEqual([res.status, res.body], [
    409,
    { success: false, error: "Fixture does not match the dedicated core-smoke board" },
  ]);
});

test("the smoke route refuses a fixture whose fields changed type or shape", async () => {
  const { agentId, ...withoutAgent } = smokeFixture;
  assert.ok(agentId);
  for (const body of [
    { ...smokeFixture, projectId: "71" },
    { ...smokeFixture, runId: "smoke run" },
    withoutAgent,
  ]) {
    const res = await smokePost(body);
    assert.deepEqual([res.status, res.body], [400, invalidFixture]);
  }
});

test("the smoke route keeps Invalid JSON body for a body that is not an object", async () => {
  for (const body of ["{not json", []]) {
    const res = await smokePost(body);
    assert.deepEqual([res.status, res.body], [400, invalidJson]);
  }
});

const chat = load("src/app/api/mcp/chat/sessions/[sessionId]/messages/route.ts", {
  "next/server": { NextResponse: response },
  "@/lib/mcp/routeWrapper": {
    wrapMcpRoute: (handler) => (request) => handler(request),
    checkMcpRouteRateLimit: async () => null,
    validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: "agent-1", teamScope: null }),
  },
  "@/lib/agents/chatAccess": {
    loadAgentTokenChatSession: async () => ({ ok: false, status: 404, error: "Chat session not found" }),
  },
  "@/lib/prisma": { default: {} },
  "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => ({}) },
  "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  "@/lib/mcp/tasks/agentMutationFence": { TaskTeamScopeError: class TaskTeamScopeError extends Error {} },
  "@/lib/agentRuns/model": { AGENT_CHAT_SYSTEM_MESSAGES: [], isAgentChatSystemMessage: () => false },
  "@/lib/agents/chatBroadcast": { broadcastChatSession: async () => null },
  "@/lib/agents/agentChatActivity": { listAgentChatActivity: async () => [] },
  "@/lib/agents/chatActivityFeed": { activityContextMessages: () => [], asksForAgentActivity: () => false },
  "@/lib/mcp/agents/scopes": { requireRole: async () => null },
  "@/lib/mcp/tasks/services": {
    getSectionForTask: async () => ({ error: null }),
    validateProjectAccess: async () => ({ error: null }),
  },
  "@/lib/agents/chatTicketProposal": {
    chatTicketProposalSelect: {},
    parseChatTicketProposal: () => ({ proposal: null, error: null }),
    serializeChatTicketProposal: () => null,
  },
  "@/lib/agents/chatContext": {
    agentChatContextPayload: () => ({ text: "" }),
    readableAgentChatContextIds: async () => new Set(),
  },
});

function chatPost(body) {
  return chat.POST(
    { json: async () => body },
    { params: Promise.resolve({ sessionId: "s1" }) },
  );
}

const textError = { success: false, error: "text must be 1 to 8000 characters" };
const replyError = { success: false, error: "replyToMessageId is required" };

test("a chat message keeps its text length rule", async () => {
  for (const body of [
    { replyToMessageId: "m1" },
    { text: "   ", replyToMessageId: "m1" },
    { text: "x".repeat(8001), replyToMessageId: "m1" },
  ]) {
    const res = await chatPost(body);
    assert.deepEqual([res.status, res.body], [400, textError]);
  }
});

test("a chat message needs a non-blank replyToMessageId", async () => {
  for (const body of [{ text: "hello" }, { text: "hello", replyToMessageId: "  " }]) {
    const res = await chatPost(body);
    assert.deepEqual([res.status, res.body], [400, replyError]);
  }
});

test("a chat message at the 8000 character limit reaches the session lookup", async () => {
  const res = await chatPost({ text: "x".repeat(8000), replyToMessageId: " m1 ", proposal: null });
  assert.deepEqual([res.status, res.body], [
    404,
    { success: false, error: "Chat session not found" },
  ]);
});
