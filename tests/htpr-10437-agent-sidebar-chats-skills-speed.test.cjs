const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
function deferred() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }
const settle = () => new Promise((resolve) => setImmediate(resolve));
async function waitFor(check, count) { for (let i = 0; i < 20 && check().length < count; i += 1) await settle(); }

test("agent sidebar chats GET overlaps wave 1 and wave 2 reads and skips per-agent default lookups", async () => {
  const started = []; const calls = { access: [] }; let findUniqueCalls = 0;
  const w1 = { board: deferred(), agents: deferred(), teamIds: deferred(), flag: deferred() };
  const w2 = { agentTeams: deferred(), defaults: deferred(), runs: deferred() };
  const prisma = {
    agent: { findMany: (args) => { started.push("agents"); calls.agent = args; return w1.agents.promise; } },
    chatSession: {
      findUnique: async () => { findUniqueCalls += 1; return null; },
      findMany: (args) => {
        if (args.where.agentSessionKey === "default") { started.push("defaults"); calls.defaults = args; return w2.defaults.promise; }
        started.push("sessions"); return Promise.resolve([]);
      },
    },
    agentRun: { findMany: (args) => { started.push("runs"); calls.runs = args; return w2.runs.promise; } },
  };
  const route = loadModule("src/app/api/agent-sidebar-chats/route.ts", {
    "next/server": { NextRequest: class {}, NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/agentStatus/chip": { AGENT_STATUS_MAX_AGE_MS: 300000 },
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/agents/chatAccess": {
      loadSidebarChatBoard: () => { started.push("board"); return w1.board.promise; },
      userTeamIds: (userId) => { started.push("teams"); calls.teamUser = userId; return w1.teamIds.promise; },
      loadUserAgentChatSession: async ({ sessionId }) => { calls.access.push(sessionId); return { ok: true, agentId: "agent-1" }; },
    },
    "@/lib/agents/chatService": { openAgentChat: async () => null },
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
    "@/lib/agents/chatAvailability": { agentChatDeliveryMode: () => "webhook" },
    "@/lib/flags/definitions/htpr-7742-agent-chat-all": { HTPR_7742_AGENT_CHAT_ALL_FLAG: "htpr-7742-agent-chat-all" },
    "@/utils/controllers/agents/boardMembers": { getAgentTeamIds: (ids) => { started.push("agentTeams"); calls.agentTeamIds = ids; return w2.agentTeams.promise; } },
    "@/lib/flags": stubFlags({ "htpr-7742-agent-chat-all": () => { started.push("flag"); return w1.flag.promise; } }),
    "@/lib/api/rateLimit": { checkRestRateLimit: async () => null },
    "@/lib/agentRuns/service": { browserMutationIsSameOrigin: () => true },
    "@/lib/api/bodySchemas": { agentChatSessionSchema: { safeParse: () => ({ success: false }) }, agentChatTargetSchema: { safeParse: () => ({ success: false }) } },
  });
  const pending = route.GET({ headers: new Headers(), nextUrl: new URL("https://app.hypertask.ai/api/agent-sidebar-chats?projectId=15") });
  await waitFor(() => started, 4);
  assert.deepEqual([...started].sort(), ["agents", "board", "flag", "teams"]);
  assert.equal(calls.agent.relationLoadStrategy, "join");
  w1.board.resolve({ id: 15 });
  w1.agents.resolve([{ id: "agent-1", userId: 6, displayName: "Runner", photoURL: null, runtimeType: "EXTERNAL", heartbeatAt: null, runtimeGeneration: 1, agentWebhookSubscription: null }]);
  w1.teamIds.resolve([]);
  w1.flag.resolve(true);
  await waitFor(() => started, 7);
  assert.deepEqual([...started].slice(4).sort(), ["agentTeams", "defaults", "runs"]);
  assert.deepEqual(calls.agentTeamIds, ["agent-1"]);
  assert.equal(calls.defaults.where.agentSessionKey, "default");
  assert.deepEqual(calls.defaults.where.OR, [{ userId: 6, agentId: "agent-1" }]);
  assert.deepEqual(calls.runs.where.agentId.in, ["agent-1"]);
  assert.equal(calls.runs.where.status, "ACTIVE");
  assert.deepEqual(calls.runs.distinct, ["agentId"]);
  assert.equal(findUniqueCalls, 0);
  w2.agentTeams.resolve(new Map([["agent-1", "team-a"]]));
  w2.defaults.resolve([{ id: "session-1", userId: 6, agentId: "agent-1" }]);
  w2.runs.resolve([{ agentId: "agent-1" }]);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.agents.length, 1);
  assert.equal(response.body.agents[0].sessionId, "session-1");
  assert.equal(response.body.agents[0].status, "working");
  assert.equal(response.body.agents[0].deliveryMode, "webhook");
  assert.deepEqual(calls.access, ["session-1"]);
  assert.equal(findUniqueCalls, 0);
});

test("skills MCP GET overlaps project access, skill listing, and the built-in skills flag", async () => {
  const started = []; const gates = { access: deferred(), skills: deferred(), flag: deferred() };
  const route = loadModule("src/lib/mcp/operations/skills/operation.ts", {
    "next/server": { NextRequest: class {}, NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
    },
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => ({ body: { success: false }, status: 401 }) },
    "@/lib/api/refusal": { RefusalError: class extends Error {}, refusalOf: () => null, refusalResponse: () => null },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/app/api/ai/_lib/customInstructions": {
      assertProjectAccess: () => { started.push("access"); return gates.access.promise; },
      withScopedProjectWrite: async () => null,
    },
    "@/app/api/ai/_lib/skillAccess": { assertSkillScopeAccess: async () => ({}), skillErrorResponse: () => ({ body: { success: false }, status: 500 }) },
    "@/app/api/ai/_lib/skillMarkdown": { MAX_SKILL_BODY_BYTES: 65536, parseSkillMarkdown: () => ({}), slugifySkill: (value) => value },
    "@/lib/prisma": { default: { aI_Skill: { findMany: () => { started.push("skills"); return gates.skills.promise; } } } },
    "@/lib/flags": stubFlags({ "htpr-7745-builtin-board-skills": () => { started.push("builtin"); return gates.flag.promise; } }),
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });
  const pending = route.GET({ nextUrl: { searchParams: new URLSearchParams("project_id=15") } });
  await waitFor(() => started, 3);
  assert.deepEqual([...started].sort(), ["access", "builtin", "skills"]);
  gates.access.resolve();
  gates.skills.resolve([{ id: 1, name: "Review", enabled: true }]);
  gates.flag.resolve(false);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.body.total, 1);
  assert.deepEqual(response.body.skills, [{ id: 1, name: "Review", enabled: true, status: "enabled" }]);
});
