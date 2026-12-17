const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise((resolve) => setImmediate(resolve));
const noAccessStub = new Proxy({}, { get: () => () => ({}) });
const prismaSql = { sql: (strings, ...values) => ({ text: strings.join("?"), values }) };

function loadAccess(prisma) {
  return loadModule("src/lib/agents/chatAccess.ts", {
    "./chatContentScope": { chatAudienceWhere: () => ({}), chatContentScopeWhere: async () => ({}) },
    "@/utils/controllers/projects/getAllIncludes": noAccessStub,
    "@/lib/prisma": { default: prisma },
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
  });
}

test("loadUserAgentChatSession fast path reads nothing and still enforces access", async () => {
  let calls = 0;
  const touch = async () => { calls += 1; return null; };
  const prisma = {
    chatSession: { findFirst: touch },
    member_Team: { findMany: touch },
    project: { findFirst: touch },
    agent: { findFirst: touch },
  };
  const { loadUserAgentChatSession } = loadAccess(prisma);
  const base = {
    sessionId: "s1", userId: 6, sidebarProjectId: 15, select: {},
    verifiedSidebarBoard: true, preloadedTeamIds: ["team-a"],
  };
  const owner = await loadUserAgentChatSession({ ...base,
    verifiedAgent: { id: "agent-1", userId: 6, crossTeamHomeTeamId: null },
    preloadedSession: { id: "s1", userId: 6, agentId: "agent-1", teamId: null } });
  assert.equal(owner.ok, true);
  assert.equal(owner.sharedConversationEnabled, true);
  assert.equal(calls, 0);
  const outsider = await loadUserAgentChatSession({ ...base, userId: 9,
    verifiedAgent: { id: "agent-1", userId: 6, crossTeamHomeTeamId: null },
    preloadedSession: { id: "s1", userId: 6, agentId: "agent-1", teamId: "team-z" } });
  assert.equal(outsider.ok, false);
  assert.equal(outsider.status, 404);
  const privateCrossTeam = await loadUserAgentChatSession({ ...base, userId: 7,
    verifiedAgent: { id: "agent-1", userId: 6, crossTeamHomeTeamId: "home" },
    preloadedSession: { id: "s1", userId: 7, agentId: "agent-1", teamId: null } });
  assert.equal(privateCrossTeam.ok, false);
  assert.equal(calls, 0);
});

test("loadUserAgentChatSession general path overlaps identity, team and board reads", async () => {
  const started = [];
  const gates = { identity: deferred(), teams: deferred(), board: deferred() };
  const prisma = {
    chatSession: {
      findFirst: async (args) => {
        if (started.includes("identity")) {
          started.push("session");
          return args.where.OR ? { id: "s1", agentId: "agent-1" } : null;
        }
        started.push("identity");
        return gates.identity.promise;
      },
    },
    member_Team: { findMany: () => { started.push("teams"); return gates.teams.promise; } },
    project: { findFirst: () => { started.push("board"); return gates.board.promise; } },
  };
  const { loadUserAgentChatSession } = loadAccess(prisma);
  const pending = loadUserAgentChatSession({
    sessionId: "s1", userId: 6, sidebarProjectId: 15, select: {},
    verifiedAgent: { id: "agent-1", userId: 6, crossTeamHomeTeamId: null },
  });
  for (let i = 0; i < 10 && started.length < 3; i += 1) await settle();
  assert.deepEqual([...started].sort(), ["board", "identity", "teams"]);
  gates.identity.resolve({ id: "s1", agentId: "agent-1", agent: { userId: 6, crossTeamHomeTeamId: null } });
  gates.teams.resolve([{ teamId: "team-a" }]);
  gates.board.resolve({ id: 15 });
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(result.agentId, "agent-1");
});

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
      loadUserAgentChatSession: async (args) => { accessCalls.push(args); return { ok: true, agentId: args.verifiedAgent?.id ?? "agent-1" }; },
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

test("agent sidebar chats passes preloaded hints and batches session lists with lateral SQL", async () => {
  const accessCalls = [];
  const rawCalls = [];
  const sessionQueries = [];
  const prisma = {
    agent: { findMany: async () => agents },
    chatSession: { findMany: async (args) => { if (args.where.agentSessionKey === "default") return defaults; sessionQueries.push(args); return []; } },
    agentRun: { findMany: async () => [] },
    $queryRaw: async (query) => { rawCalls.push(query); return [
      { ownerUserId: 6, agentId: "agent-1", id: "c1", title: "A", updatedAt: new Date(3), createdAt: new Date(1) },
      { ownerUserId: 7, agentId: "agent-2", id: "c2", title: "B", updatedAt: new Date(4), createdAt: new Date(2) },
    ]; },
  };
  const { GET } = loadRoute(prisma, accessCalls);
  const response = await GET(req);
  assert.equal(response.status, 200);
  assert.equal(accessCalls.length, 2);
  assert.equal(accessCalls[0].verifiedSidebarBoard, true);
  assert.equal(accessCalls[0].verifiedAgent.id, "agent-1");
  assert.deepEqual(accessCalls[0].preloadedTeamIds, ["team-a"]);
  assert.equal(accessCalls[0].preloadedSession.id, "s1");
  assert.equal(rawCalls.length, 1);
  assert.equal(sessionQueries.length, 0);
  assert.deepEqual(response.body.agents.map((agent) => agent.sessions.map((session) => session.id)), [["c1"], ["c2"]]);
});

test("agent sidebar chats falls back to per-agent findMany when raw queries are unavailable", async () => {
  const accessCalls = [];
  const sessionQueries = [];
  const prisma = {
    agent: { findMany: async () => agents },
    chatSession: { findMany: async (args) => {
      if (args.where.agentSessionKey === "default") return defaults;
      sessionQueries.push(args);
      return [{ id: `list-${args.where.agentId}`, title: null, updatedAt: new Date(), createdAt: new Date() }];
    } },
    agentRun: { findMany: async () => [] },
  };
  const { GET } = loadRoute(prisma, accessCalls);
  const response = await GET(req);
  assert.equal(response.status, 200);
  assert.equal(sessionQueries.length, 2);
  assert.deepEqual(sessionQueries.map((query) => query.where.agentId), ["agent-1", "agent-2"]);
  assert.deepEqual(response.body.agents.map((agent) => agent.sessions.map((session) => session.id)), [["list-agent-1"], ["list-agent-2"]]);
});
