const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function waitFor(check) {
  for (let i = 0; i < 20 && !check(); i += 1) await settle();
}

function loadAgentsRoute({ access = true } = {}) {
  const calls = { agentArgs: [], oauthArgs: [], agentReads: 0 };
  const prisma = {
    team: { findFirst: async () => ({ id: "team-1" }) },
    agent: {
      findMany: async (args) => {
        calls.agentArgs.push(args);
        calls.agentReads += 1;
        return [
          {
            id: "agent-1",
            displayName: "Agent One",
            visibility: "TEAM",
            photoURL: null,
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            revokedAt: null,
            crossTeamHomeTeamId: null,
            crossTeamAccessGranted: null,
            userId: 6,
            mcpTokenJti: null,
            mcpTokenExpiresAt: null,
            permissions: null,
            runtimeType: "EXTERNAL",
            prompt: null,
            modelOptionId: null,
            heartbeatAt: null,
            byokApiKeys: [],
            members: [],
          },
        ];
      },
    },
    comment: { groupBy: async () => [] },
    oAuthAuthorizationCode: {
      findMany: async (args) => {
        calls.oauthArgs.push(args);
        return [];
      },
    },
  };
  const route = loadModule("src/app/api/agents/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/flags": {
      ...stubFlags({}),
      isOwnerOrQaUserId: async () => true,
    },
    "@/lib/agents/crossTeam": {
      crossTeamAgentsEnabled: async () => false,
      ownerTeamWhere: () => ({}),
    },
    "@/lib/agents/maskAgentProviderKey": { maskAgentProviderKey: () => null },
    "@/lib/mcp/auth": {},
    "@/utils/controllers/agents/boardMembers": {},
    "@/utils/controllers/agents/teamScope": { getAgentTeamId: () => "team-1" },
    "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: async () => access },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "@/utils/controllers/agents/ensureDefaultTeamAgent": {
      ensureDefaultTeamAgent: async () => ({ id: "agent-1", created: false }),
      lockTeamAgentSeed: async () => {},
    },
  });
  return { route, calls };
}

test("agents GET keeps defaults without relationLoadStrategy on both list queries", async () => {
  const { route, calls } = loadAgentsRoute();
  const response = await route.GET(new NextRequest("https://app.hypertask.ai/api/agents?teamId=team-1"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.agents.length, 1);
  assert.equal(body.agents[0].id, "agent-1");
  assert.equal(body.agents[0].createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(body.agents[0].role, "write");
  assert.deepEqual(body.agents[0].boards, []);
  assert.equal(calls.agentArgs.length, 1);
  assert.equal(Object.hasOwn(calls.agentArgs[0], "relationLoadStrategy"), false);
  assert.equal(calls.oauthArgs.length, 1);
  assert.equal(Object.hasOwn(calls.oauthArgs[0], "relationLoadStrategy"), false);
  assert.deepEqual(calls.oauthArgs[0].distinct, ["agent_id"]);
});

function loadEvalRoute(fetchImpl) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  const route = loadModule("src/app/api/agents/mcp-client-eval/route.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/flags": {
      ...stubFlags({}),
      isOwnerOrQaUserId: async () => true,
    },
    "@/lib/mcpClientEval/latest.json": { marker: "bundled-latest" },
  });
  return {
    route,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

test("mcp-client-eval GET caches a successful report across concurrent and repeated calls", async () => {
  const remoteReport = { marker: "remote-report", generatedAt: "2026-02-01T00:00:00.000Z" };
  let fetchCalls = 0;
  let resolveFetch;
  const { route, restore } = loadEvalRoute(async () => {
    fetchCalls += 1;
    return new Promise((resolve) => {
      resolveFetch = resolve;
    });
  });
  try {
    const request = () => new NextRequest("https://app.hypertask.ai/api/agents/mcp-client-eval");
    const first = route.GET(request());
    const second = route.GET(request());
    await waitFor(() => typeof resolveFetch === "function");
    assert.equal(fetchCalls, 1);
    resolveFetch({ ok: true, json: async () => remoteReport });
    const [firstResponse, secondResponse] = await Promise.all([first, second]);
    assert.equal(firstResponse.status, 200);
    assert.equal(secondResponse.status, 200);
    assert.deepEqual((await firstResponse.json()).report, remoteReport);
    assert.deepEqual((await secondResponse.json()).report, remoteReport);
    const thirdResponse = await route.GET(request());
    assert.deepEqual((await thirdResponse.json()).report, remoteReport);
    assert.equal(fetchCalls, 1);
  } finally {
    restore();
  }
});

test("mcp-client-eval GET does not cache a failed fetch or the bundled fallback", async () => {
  const remoteReport = { marker: "remote-report" };
  let fetchCalls = 0;
  const { route, restore } = loadEvalRoute(async () => {
    fetchCalls += 1;
    if (fetchCalls === 1) {
      return { ok: false, json: async () => ({}) };
    }
    return { ok: true, json: async () => remoteReport };
  });
  try {
    const request = () => new NextRequest("https://app.hypertask.ai/api/agents/mcp-client-eval");
    const firstResponse = await route.GET(request());
    assert.equal(firstResponse.status, 200);
    assert.deepEqual((await firstResponse.json()).report, { marker: "bundled-latest" });
    const secondResponse = await route.GET(request());
    assert.equal(secondResponse.status, 200);
    assert.deepEqual((await secondResponse.json()).report, remoteReport);
    assert.equal(fetchCalls, 2);
  } finally {
    restore();
  }
});

function loadPendingRoute() {
  const calls = { webhookReads: 0, readableReads: 0 };
  const state = { webhookActive: false, messages: [] };
  const prisma = {
    $transaction: async (operation) => operation(tx),
  };
  const tx = {
    $queryRaw: async (...args) => {
      const sql = Array.isArray(args[0])
        ? require("@prisma/client").Prisma.sql(args[0], ...args.slice(1)).sql
        : String(args[0]);
      if (/FROM "Agent"/.test(sql)) return [{ id: "agent-1", userId: 6 }];
      if (/WITH pending AS/.test(sql)) return state.messages;
      return [];
    },
    agentWebhookSubscription: {
      findUnique: async () => {
        calls.webhookReads += 1;
        return state.webhookActive ? { active: true, events: ["chat.message"] } : null;
      },
    },
    chatSession: { findMany: async () => [] },
  };
  const route = loadModule("src/app/api/mcp/chat/pending/route.ts", {
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ agentId: "agent-1", user: { id: 6 }, teamScope: null }),
    },
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": stubFlags({ "htpr-7742-agent-chat-all": false }),
    "@/lib/flags/definitions/htpr-7742-agent-chat-all": { HTPR_7742_AGENT_CHAT_ALL_FLAG: "htpr-7742-agent-chat-all" },
    "@/lib/agents/chatContext": {
      agentChatContextPayload: (text) => ({ text }),
      readableAgentChatContextIds: async () => {
        calls.readableReads += 1;
        return new Set();
      },
    },
    "@/lib/agents/chatHeartbeat": { refreshAgentChatHeartbeat: async () => true },
    "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => ({}) },
  });
  return { route, calls, state };
}

test("pending GET skips unused webhook and context lookups while keeping delivery suppression", async () => {
  const webhookRequest = () => new NextRequest("https://app.hypertask.ai/api/mcp/chat/pending");
  const unansweredRequest = () => new NextRequest("https://app.hypertask.ai/api/mcp/chat/pending?unanswered=true");

  const first = loadPendingRoute();
  first.state.webhookActive = true;
  const suppressed = await first.route.GET(webhookRequest());
  assert.equal(suppressed.status, 200);
  assert.deepEqual(await suppressed.json(), { success: true, messages: [] });
  assert.equal(first.calls.webhookReads, 1);
  assert.equal(first.calls.readableReads, 0);

  const second = loadPendingRoute();
  second.state.webhookActive = true;
  second.state.messages = [
    { id: "message-1", sessionId: "session-1", text: "Hello", userName: "Valentin" },
  ];
  const unanswered = await second.route.GET(unansweredRequest());
  assert.equal(unanswered.status, 200);
  assert.deepEqual(await unanswered.json(), {
    success: true,
    messages: [{ id: "message-1", sessionId: "session-1", text: "Hello", userName: "Valentin" }],
  });
  assert.equal(second.calls.webhookReads, 0);
  assert.equal(second.calls.readableReads, 1);

  const third = loadPendingRoute();
  third.state.webhookActive = true;
  third.state.messages = [];
  const empty = await third.route.GET(unansweredRequest());
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { success: true, messages: [] });
  assert.equal(third.calls.webhookReads, 0);
  assert.equal(third.calls.readableReads, 0);
});
