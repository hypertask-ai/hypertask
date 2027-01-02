const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
async function waitFor(items, count) {
  for (let i = 0; i < 20 && items.length < count; i += 1) await settle();
}

function loadActions({ viewer = 6, findTeam, findMembership }) {
  const prisma = { team: { findFirst: findTeam }, member_Team: { findFirst: findMembership } };
  return loadModule("src/lib/serverActions/index.ts", {
    "next/headers": { cookies: async () => "" },
    "@/lib/constants/APIRouteConstants": { taskWriterRoute: "/api/ai/task-writer" },
    "@/utils/api/invite/generatePublicInviteController": {},
    "../prisma": { default: prisma },
    "./actionUser": { actionUserIdOrNull: async () => viewer },
    "@/utils/controllers/teams/getTeamAiSettingsForViewer": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "./uploadAttachmentToAICustomInstruction": {},
  });
}

test("checkIfUserIsNew starts both lookups before either resolves", async () => {
  const started = [];
  const teams = deferred();
  const members = deferred();
  const { checkIfUserIsNew } = loadActions({
    findTeam: (args) => { started.push(["team", args]); return teams.promise; },
    findMembership: (args) => { started.push(["member", args]); return members.promise; },
  });
  const pending = checkIfUserIsNew(6);
  await waitFor(started, 2);
  assert.deepEqual(started, [
    ["team", { where: { googleAccount: { userId: 6 } }, select: { id: true } }],
    ["member", { where: { userId: 6 }, select: { id: true } }],
  ]);
  teams.resolve(null);
  members.resolve(null);
  assert.equal(await pending, true);
});

for (const [ownsTeam, isMember, expected] of [[false, false, true], [true, false, false], [false, true, false], [true, true, false]]) {
  test(`checkIfUserIsNew returns ${expected} when owned team is ${ownsTeam} and membership is ${isMember}`, async () => {
    const { checkIfUserIsNew } = loadActions({
      findTeam: async () => ownsTeam ? { id: "team-1" } : null,
      findMembership: async () => isMember ? { id: 1 } : null,
    });
    assert.equal(await checkIfUserIsNew(6), expected);
  });
}

test("checkIfUserIsNew returns null without lookups when the viewer is refused", async () => {
  let lookups = 0;
  const find = async () => { lookups += 1; return null; };
  const { checkIfUserIsNew } = loadActions({ viewer: null, findTeam: find, findMembership: find });
  assert.equal(await checkIfUserIsNew(6), null);
  assert.equal(lookups, 0);
});

const allowed = (agentId = "agent-1") => ({ ok: true, agentId });
const refused = { ok: false, status: 404, error: "Not found" };

function sidebar({ access, before, hasSession = true, agent = {}, agentTeam = "team-a" }) {
  const calls = [];
  const listQueries = [];
  const row = {
    id: "agent-1", userId: 6, displayName: "Runner", photoURL: null, runtimeType: "EXTERNAL",
    heartbeatAt: null, runtimeGeneration: 1, crossTeamHomeTeamId: null, agentWebhookSubscription: null, ...agent,
  };
  const prisma = {
    agent: { findMany: async () => [row] },
    agentRun: { findMany: async () => [] },
    chatSession: { findMany: async (args) => {
      if (args.where.agentSessionKey === "default") {
        return hasSession ? [{ id: "session-1", userId: row.userId, agentId: row.id, teamId: "team-a" }] : [];
      }
      listQueries.push(args);
      return [];
    } },
  };
  const { GET } = loadModule("src/app/api/agent-sidebar-chats/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/agentStatus/chip": { AGENT_STATUS_MAX_AGE_MS: 300000 },
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/agents/chatAccess": {
      loadSidebarChatBoard: async () => ({ id: 15 }),
      userTeamIds: async () => ["team-a"],
      loadUserAgentChatSession: (args) => { calls.push(args); return access(args.sessionId); },
    },
    "@/lib/agents/chatService": {},
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
    "@/lib/agents/chatAvailability": { agentChatDeliveryMode: () => "webhook" },
    "@/utils/controllers/agents/boardMembers": { getAgentTeamIds: async () => new Map([["agent-1", agentTeam]]) },
    "@/lib/api/rateLimit": {},
    "@/lib/agentRuns/service": {},
    "@/lib/api/bodySchemas": {},
  });
  const query = new URLSearchParams({ projectId: "15", agentId: "agent-1", ...(before ? { before } : {}) });
  const run = () => GET({ headers: new Headers(), nextUrl: new URL(`https://app.hypertask.ai/api/agent-sidebar-chats?${query}`) });
  return { run, calls, listQueries, ids: () => calls.map(({ sessionId }) => sessionId) };
}

async function assertListed(fixture, listed) {
  const response = await fixture.run();
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.agents.map(({ id }) => id), listed ? ["agent-1"] : []);
  assert.equal(fixture.listQueries.length, listed ? 1 : 0);
}

test("sidebar pagination starts both access checks before either resolves", async () => {
  const gates = { "session-1": deferred(), "older-1": deferred() };
  const fixture = sidebar({ before: "older-1", access: (id) => gates[id].promise });
  const pending = fixture.run();
  await waitFor(fixture.calls, 2);
  assert.deepEqual(fixture.calls, ["session-1", "older-1"].map((sessionId) => ({
    sessionId, userId: 6, sidebarProjectId: 15, actingAgentId: undefined, select: {},
  })));
  gates["older-1"].resolve(allowed());
  gates["session-1"].resolve(allowed());
  const response = await pending;
  assert.equal(response.body.agents[0].sessionId, "session-1");
  assert.deepEqual(fixture.listQueries[0].cursor, { id: "older-1" });
  assert.equal(fixture.listQueries[0].skip, 1);
});

for (const [label, results] of [
  ["the default session is refused", { "session-1": refused, "older-1": allowed() }],
  ["the cursor session is refused", { "session-1": allowed(), "older-1": refused }],
  ["the cursor belongs to another agent", { "session-1": allowed(), "older-1": allowed("agent-2") }],
]) {
  test(`sidebar pagination hides the agent when ${label}`, async () => {
    await assertListed(sidebar({ before: "older-1", access: async (id) => results[id] }), false);
  });
}

for (const [label, result, listed] of [
  ["lists the agent when allowed", allowed(), true],
  ["hides the agent when refused", refused, false],
  ["hides the agent when the session belongs to another agent", allowed("agent-2"), false],
]) {
  test(`sidebar pagination from the default session checks access once and ${label}`, async () => {
    const fixture = sidebar({ before: "session-1", access: async () => result });
    await assertListed(fixture, listed);
    assert.deepEqual(fixture.ids(), ["session-1"]);
  });
}

test("sidebar without a cursor checks only the default session and ignores its agent id", async () => {
  const fixture = sidebar({ access: async () => allowed("agent-2") });
  await assertListed(fixture, true);
  assert.deepEqual(fixture.ids(), ["session-1"]);
});

for (const [label, result, listed] of [
  ["allowed", allowed(), true],
  ["refused", refused, false],
  ["another agent's", allowed("agent-2"), false],
]) {
  test(`sidebar without a default session checks only the cursor when it is ${label}`, async () => {
    const fixture = sidebar({ before: "older-1", hasSession: false, access: async () => result });
    await assertListed(fixture, listed);
    assert.deepEqual(fixture.ids(), ["older-1"]);
  });
}

for (const [label, options] of [
  ["a teammate's native agent", { agent: { userId: 7, runtimeType: "NATIVE" } }],
  ["an agent outside the viewer's teams with no default session", { agent: { userId: 7 }, agentTeam: "team-b", hasSession: false }],
]) {
  test(`sidebar rejects ${label} before any access check`, async () => {
    const fixture = sidebar({ before: "older-1", access: async () => allowed(), ...options });
    await assertListed(fixture, false);
    assert.deepEqual(fixture.ids(), []);
  });
}
