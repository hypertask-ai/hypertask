const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { load } = require("./task-route-loader.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const projectWhereKey = "getProject" + "Where";

function makeAgent(id = "native-1") {
  return {
    id, displayName: "Native", visibility: "Public", photoURL: null, prompt: "hi", modelOptionId: "m1",
    createdAt: new Date("2026-10-01T00:00:00.000Z"), revokedAt: null, archivedAt: null, heartbeatAt: null,
    permissions: { postsToImportant: false }, runtimeType: "EXTERNAL", byokApiKeys: [], members: [],
  };
}

function ownedRoute({ agents = [makeAgent()], seeded = 0 } = {}) {
  const calls = { findMany: 0, slugs: 0 };
  const db = {
    agent: { findMany: async () => { calls.findMany += 1; return agents; } },
    comment: { groupBy: async () => [] },
    $queryRaw: async () => [{ agentId: "native-1", unread: 0n, lastMessageAt: new Date("2026-10-28T12:00:00Z") }],
  };
  const route = load("src/app/api/agents/owned/route.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 77 }) },
    "@/lib/flags": { isOwnerOrQaUserId: async () => true },
    "@/utils/controllers/agents/ensureDefaultTeamAgent": { ensureDefaultAgentsOnAccessibleTeams: async () => seeded },
    "@/utils/controllers/projects/getAllIncludes": { [projectWhereKey]: () => ({}) },
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => false },
    "@/lib/agents/ownedSlugs": { ownedAgentSlugs: async () => { calls.slugs += 1; return new Map(); } },
    "@/lib/agents/working": { workingOnByAgent: async () => new Map() },
    "@/lib/agents/maskAgentProviderKey": { maskAgentProviderKey: () => null },
    "@/lib/aiAllowancePolicy": { aiAllowancePeriod: () => null, parseAllowanceTeamStamp: () => null },
    "@/app/api/ai/_lib/heartbeatExecution": { heartbeatAllowanceNoticeId: () => "notice" },
    "@/lib/nativeAgent/agentMessageEnvelope": { agentMessageMarker: () => "MARKER" },
    "@/lib/aiModelOptions": { getAiModelOptionById: () => null },
  });
  return { route, calls };
}

test("workingOnByAgent joins task relations", async () => {
  const calls = [];
  const db = { taskLease: { findMany: async (args) => { calls.push(args); return []; } } };
  const { workingOnByAgent } = load("src/lib/agents/working.ts", {
    "@/lib/flags": stubFlags({ "htpr-11134-with-project-access": true }),
    "@/lib/prisma": { default: db },
    "@/utils/controllers/projects/getAllIncludes": { [projectWhereKey]: () => ({}) },
  });
  assert.equal((await workingOnByAgent(["a"], 5)).size, 0);
  assert.equal(calls[0].relationLoadStrategy, "join");
});

test("agent rooms GET joins project relations", async () => {
  const calls = [];
  const db = { project: { findMany: async (args) => {
    calls.push(args);
    return [{ id: 15, name: "Board", title: null, agentRoom: null, members: [] }];
  } } };
  const route = load("src/app/api/agent-rooms/route.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 5 }) },
    "@/utils/controllers/projects/getAllIncludes": { [projectWhereKey]: () => ({}) },
  });
  const response = await route.GET(new NextRequest("https://example.test/api/agent-rooms"));
  assert.equal(response.status, 200);
  assert.equal(calls[0].relationLoadStrategy, "join");
});

test("ensureDefaultAgentsOnAccessibleTeams dedupes teams and joins agent members", async () => {
  const calls = [];
  const db = {
    project: { findMany: async (args) => { calls.push(["project", args]); return []; } },
    team: { findMany: async (args) => { calls.push(["team", args]); return []; } },
    agent: { findMany: async (args) => { calls.push(["agent", args]); return []; } },
  };
  const { ensureDefaultAgentsOnAccessibleTeams } = load("src/utils/controllers/agents/ensureDefaultTeamAgent.ts", {
    "@/utils/controllers/projects/getAllIncludes": { [projectWhereKey]: () => ({}) },
  });
  assert.equal(await ensureDefaultAgentsOnAccessibleTeams(7, db), 0);
  assert.deepEqual(calls.find(([name]) => name === "project")[1].distinct, ["teamId"]);
  assert.equal(Object.hasOwn(calls.find(([name]) => name === "agent")[1], "relationLoadStrategy"), false);
});

test("owned route re-fetches agents after seeding", async () => {
  const { route, calls } = ownedRoute({ seeded: 1 });
  const response = await route.GET(new NextRequest("https://example.test/api/agents/owned"));
  assert.equal(response.status, 200);
  assert.equal(calls.findMany, 2);
});

test("owned route uses ownedAgentSlugs only at the agent cap", async () => {
  const under = ownedRoute({ agents: Array.from({ length: 199 }, (_, i) => makeAgent(`agent-${i}`)) });
  assert.equal((await under.route.GET(new NextRequest("https://example.test/api/agents/owned"))).status, 200);
  assert.equal(under.calls.slugs, 0);
  const atCap = ownedRoute({ agents: Array.from({ length: 200 }, (_, i) => makeAgent(`agent-${i}`)) });
  assert.equal((await atCap.route.GET(new NextRequest("https://example.test/api/agents/owned"))).status, 200);
  assert.equal(atCap.calls.slugs, 1);
});
