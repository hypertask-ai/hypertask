const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const prismaSql = { sql: (strings, ...values) => ({ text: strings.join("?"), values }) };

function loadRoute(prisma, accessCalls) {
  return loadModule("src/app/api/agent-sidebar-chats/route.ts", {
    "next/server": { NextRequest: class {}, NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/agentStatus/chip": { AGENT_STATUS_MAX_AGE_MS: 300000 },
    "@prisma/client": { Prisma: prismaSql },
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/agents/chatAccess": {
      loadSidebarChatBoard: async () => ({ id: 15 }),
      userTeamIds: async () => ["team-a"],
      loadUserAgentChatSession: async (args) => { accessCalls.push(args); return { ok: true, agentId: "agent-1" }; },
    },
    "@/lib/agents/chatService": { openAgentChat: async () => null },
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
    "@/lib/agents/chatAvailability": { agentChatDeliveryMode: () => "webhook" },
    "@/lib/flags/definitions/htpr-7742-agent-chat-all": { HTPR_7742_AGENT_CHAT_ALL_FLAG: "htpr-7742-agent-chat-all" },
    "@/utils/controllers/agents/boardMembers": { getAgentTeamIds: async () => new Map() },
    "@/lib/flags": stubFlags({ "htpr-7742-agent-chat-all": true }),
    "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
    "@/lib/agentRuns/service": { browserMutationIsSameOrigin: () => true },
    "@/lib/api/bodySchemas": { agentChatSessionSchema: { safeParse: () => ({ success: false }) }, agentChatTargetSchema: { safeParse: () => ({ success: false }) } },
  });
}
const req = { headers: new Headers(), nextUrl: new URL("https://app.hypertask.ai/api/agent-sidebar-chats?projectId=15") };
const agents = [
  { id: "agent-1", userId: 6, displayName: "One", photoURL: null, runtimeType: "EXTERNAL", heartbeatAt: null, runtimeGeneration: 1, crossTeamHomeTeamId: null, agentWebhookSubscription: null },
  { id: "agent-2", userId: 7, displayName: "Two", photoURL: null, runtimeType: "EXTERNAL", heartbeatAt: null, runtimeGeneration: 1, crossTeamHomeTeamId: null, agentWebhookSubscription: null },
];
const defaults = [
  { id: "s1", userId: 6, agentId: "agent-1", teamId: "team-a" },
  { id: "s2", userId: 7, agentId: "agent-2", teamId: null },
];

test("agent sidebar chats batches active runs and session lists with SQL when raw queries are available", async () => {
  const accessCalls = [];
  const rawCalls = [];
  const sessionQueries = [];
  let agentRunCalls = 0;
  const prisma = {
    agent: { findMany: async () => agents },
    chatSession: { findMany: async (args) => { if (args.where.agentSessionKey === "default") return defaults; sessionQueries.push(args); return []; } },
    agentRun: { findMany: async () => { agentRunCalls += 1; return []; } },
    $queryRaw: async (query) => {
      rawCalls.push(query);
      if (query.text.includes("CROSS JOIN LATERAL")) {
        const rows = Array.from({ length: 51 }, (_, index) => ({
          ownerUserId: 6, agentId: "agent-1", id: `s1-${index}`, title: `One ${index}`, updatedAt: new Date(100 - index), createdAt: new Date(index),
        }));
        rows.push({ ownerUserId: 7, agentId: "agent-2", id: "s2-0", title: "Two 0", updatedAt: new Date(50), createdAt: new Date(1) });
        return rows;
      }
      return [{ agentId: "agent-2" }];
    },
  };
  const { GET } = loadRoute(prisma, accessCalls);
  const response = await GET(req);
  assert.equal(response.status, 200);
  assert.equal(accessCalls.length, 2);
  assert.equal(Object.hasOwn(accessCalls[0], "verifiedAgent"), false);
  assert.equal(Object.hasOwn(accessCalls[0], "preloadedSession"), false);
  assert.equal(rawCalls.length, 2);
  assert.equal(rawCalls.filter((query) => query.text.includes('SELECT DISTINCT "agentId" FROM "AgentRun"')).length, 1);
  assert.equal(rawCalls.filter((query) => query.text.includes("CROSS JOIN LATERAL")).length, 1);
  assert.equal(sessionQueries.length, 0);
  assert.equal(agentRunCalls, 0);
  assert.deepEqual(response.body.agents.map((agent) => agent.sessions.length), [50, 1]);
  assert.deepEqual(response.body.agents.map((agent) => agent.hasMoreSessions), [true, false]);
  assert.deepEqual(response.body.agents.map((agent) => agent.sessions[0].id), ["s1-0", "s2-0"]);
  assert.deepEqual(response.body.agents.map((agent) => agent.status), [null, "working"]);
});

test("agent sidebar chats falls back to per-agent findMany when raw queries are unavailable", async () => {
  const accessCalls = [];
  const sessionQueries = [];
  const runQueries = [];
  const prisma = {
    agent: { findMany: async () => agents },
    chatSession: { findMany: async (args) => {
      if (args.where.agentSessionKey === "default") return defaults;
      sessionQueries.push(args);
      return [{ id: `list-${args.where.agentId}`, title: null, updatedAt: new Date(), createdAt: new Date() }];
    } },
    agentRun: { findMany: async (args) => { runQueries.push(args); return [{ agentId: "agent-1" }]; } },
  };
  const { GET } = loadRoute(prisma, accessCalls);
  const response = await GET(req);
  assert.equal(response.status, 200);
  assert.equal(accessCalls.length, 2);
  assert.equal(Object.hasOwn(accessCalls[0], "verifiedAgent"), false);
  assert.equal(runQueries.length, 1);
  assert.deepEqual(runQueries[0].distinct, ["agentId"]);
  assert.equal(sessionQueries.length, 2);
  assert.deepEqual(sessionQueries.map((query) => query.where.agentId), ["agent-1", "agent-2"]);
  assert.deepEqual(response.body.agents.map((agent) => agent.sessions.map((session) => session.id)), [["list-agent-1"], ["list-agent-2"]]);
  assert.deepEqual(response.body.agents.map((agent) => agent.status), ["working", null]);
});
