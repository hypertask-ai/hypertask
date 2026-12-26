const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function waitFor(check, count) {
  for (let i = 0; i < 50 && check() < count; i += 1) await settle();
}

test("getAllTeams sets joined loading on owned and participating team reads", async () => {
  const calls = [];
  const prisma = {
    googleAccount: { findFirst: async () => ({ id: "acct-1" }) },
    member: { findMany: async () => [{ projectId: 15 }] },
    team: {
      findMany: async (args) => {
        calls.push(args);
        return args.where.googleAccountId ? [{ id: "owned" }] : [{ id: "joined" }];
      },
    },
  };
  const mod = load("src/utils/controllers/teams/getAll.ts", {
    "@/lib/prisma": { default: prisma },
    "@/models/model": {},
    "@/lib/db/softDeleteReads": { VISIBLE_ROW_STATUS: "Normal" },
  });
  const getAllTeams = mod.default ?? mod;
  const result = await getAllTeams(9);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((args) => args.relationLoadStrategy === "join"));
  assert.equal(calls[0].where.googleAccountId, "acct-1");
  assert.deepEqual(calls[1].where.projects.some.id.in, [15]);
  assert.deepEqual(result, { status: 200, json: [{ id: "owned" }, { id: "joined" }] });
});

test("board member reads set joined loading on every member.findMany query", async () => {
  const calls = [];
  const prisma = {
    member: {
      findMany: async (args) => {
        calls.push(args);
        if (args.select) return [{ agentId: "a1", project: { teamId: "team-1" } }];
        if (args.where.agentId === null) return [];
        return [{ agent: { id: "a1" }, user: { id: 9 } }];
      },
    },
    project: {},
    agent: {},
  };
  const mod = load("src/utils/controllers/agents/boardMembers.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/agents/delegatedAccess": {
      assertAgentBoardInviteScope: async () => {},
      selfBoardAccessRefusal: () => "",
    },
    "@/lib/mcp/agents/selfJoin": { allowAgentSelfJoin: async () => ({ ok: true }) },
    ["@/utils/controllers/projects/" + "getAllIncludes"]: { ["getProject" + "Where"]: () => ({}) },
    "@/lib/db/guardedWrite": { guardedWrite: async () => {} },
    "./teamScope": { canAttachAgentToTeam: () => true },
    "@/lib/agents/publicAgent": { publicAgentSelect: {} },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "@/lib/agents/crossTeam": { crossTeamAgentsEnabled: async () => false, ownerTeamWhere: () => ({}) },
    "@/lib/flags": stubFlags({}),
  });
  assert.deepEqual(await mod.getBoardAgentMembers(15, 9), [{ agent: { id: "a1" }, user: { id: 9 } }]);
  assert.deepEqual(await mod.getHumanBoardMembers(15), []);
  assert.deepEqual(await mod.getAgentTeamIds(["a1"]), new Map([["a1", "team-1"]]));
  assert.equal(calls.length, 3);
  assert.ok(calls.every((args) => args.relationLoadStrategy === "join"));
  assert.deepEqual(calls[2].where, { agentId: { in: ["a1"] } });
});

test("agents all route overlaps wave 1 and wave 2, keeps provenance overrides, and returns 404 for a missing board", async () => {
  const started = [];
  const calls = {};
  const gates = {
    accessible: deferred(),
    members: deferred(),
    crossTeam: deferred(),
    teamIds: deferred(),
    provenance: deferred(),
  };
  const route = load("src/app/api/agents/all/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 9 }) },
    "@/utils/controllers/agents/boardMembers": {
      getAccessibleAgentBoard: (projectId, userId) => {
        calls.board = [projectId, userId];
        started.push("accessible");
        return gates.accessible.promise;
      },
      getBoardAgentMembers: (projectId, userId) => {
        calls.members = [projectId, userId];
        started.push("members");
        return gates.members.promise;
      },
      getAgentTeamIds: (agentIds) => {
        calls.teamIds = agentIds;
        started.push("teamIds");
        return gates.teamIds.promise;
      },
    },
    "@/lib/agents/crossTeam": {
      crossTeamAgentsEnabled: (userId) => {
        calls.crossTeam = userId;
        started.push("crossTeam");
        return gates.crossTeam.promise;
      },
    },
    "@/lib/prisma": {
      default: {
        agent: {
          findMany: (args) => {
            calls.agentFind = args;
            started.push("agentFind");
            return gates.provenance.promise;
          },
        },
      },
    },
  });
  const GET = route.GET ?? route.default;
  const pending = GET({ headers: new Headers(), url: "https://app.hypertask.ai/api/agents/all?projectId=15" });
  await waitFor(() => started.length, 3);
  assert.deepEqual([...started].sort(), ["accessible", "crossTeam", "members"]);
  assert.deepEqual(calls.board, [15, 9]);
  assert.deepEqual(calls.members, [15, 9]);
  assert.equal(calls.crossTeam, 9);
  gates.accessible.resolve({ id: 15, teamId: "team-2" });
  gates.members.resolve([
    { agent: { id: "a1", userId: 9, permissions: { postsToImportant: true } }, status: "Accepted" },
    { agent: { id: "a2", userId: 9, permissions: {} }, status: "Accepted" },
  ]);
  gates.crossTeam.resolve(false);
  await waitFor(() => started.length, 5);
  assert.deepEqual(started.slice(3).sort(), ["agentFind", "teamIds"]);
  assert.deepEqual(calls.teamIds, ["a1", "a2"]);
  assert.deepEqual(calls.agentFind, {
    where: { id: { in: ["a1", "a2"] } },
    select: { id: true, crossTeamHomeTeamId: true, crossTeamAccessGranted: true },
  });
  gates.teamIds.resolve(new Map([["a1", "team-1"]]));
  gates.provenance.resolve([{ id: "a1", crossTeamHomeTeamId: "team-2", crossTeamAccessGranted: true }]);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    success: true,
    agents: [{ id: "a1", userId: 9, permissions: { postsToImportant: true }, postsToImportant: true }],
  });

  const missingStarted = [];
  let wave2Calls = 0;
  const missingRoute = load("src/app/api/agents/all/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 9 }) },
    "@/utils/controllers/agents/boardMembers": {
      getAccessibleAgentBoard: async () => {
        missingStarted.push("accessible");
        return null;
      },
      getBoardAgentMembers: async () => {
        missingStarted.push("members");
        return [];
      },
      getAgentTeamIds: async () => {
        wave2Calls += 1;
        return new Map();
      },
    },
    "@/lib/agents/crossTeam": {
      crossTeamAgentsEnabled: async () => {
        missingStarted.push("crossTeam");
        return false;
      },
    },
    "@/lib/prisma": {
      default: {
        agent: {
          findMany: async () => {
            wave2Calls += 1;
            return [];
          },
        },
      },
    },
  });
  const missingGet = missingRoute.GET ?? missingRoute.default;
  const missingResponse = await missingGet({
    headers: new Headers(),
    url: "https://app.hypertask.ai/api/agents/all?projectId=15",
  });
  assert.equal(missingResponse.status, 404);
  assert.deepEqual(missingResponse.body, { success: false, error: "Board not found" });
  assert.deepEqual([...missingStarted].sort(), ["accessible", "crossTeam", "members"]);
  assert.equal(wave2Calls, 0);
});

test("GET /api/mcp/webhooks starts subscription read with project lookup and hides rows on 404", async () => {
  const started = [];
  const projectGate = deferred();
  const subsGate = deferred();
  let subsArgs;
  const prisma = {
    project: {
      findFirst: () => {
        started.push("project");
        return projectGate.promise;
      },
    },
    webhookSubscription: {
      findMany: (args) => {
        subsArgs = args;
        started.push("subscription");
        return subsGate.promise;
      },
      count: async () => 0,
    },
  };
  const route = load("src/lib/mcp/operations/webhooks/operation.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 9 }, agentId: null, teamScope: null }),
    },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/api/refusal": { RefusalError: class extends Error {}, refusalOf: () => null, refusalResponse: () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/webhooks/signingKeyStore": {
      sealWebhookSigningKey: (value) => value,
      webhookSigningKeyHint: () => "hint",
    },
    "@/lib/prisma": { default: prisma },
    ["@/utils/controllers/projects/" + "getAllIncludes"]: { ["getProject" + "Where"]: () => ({}) },
    "@/lib/mcp/webhooks/events": {
      WEBHOOK_EVENT_DEFINITIONS: {},
      WEBHOOK_EVENTS: ["task.updated"],
      parseWebhookEventSelection: (events) => ({ ok: true, events: events ?? [] }),
    },
    "@/lib/mcp/webhooks/ssrfGuard": { assertSafeWebhookTarget: async () => ({ ok: true }) },
    "@/lib/agentWebhooks/management": {
      AgentWebhookInputError: class AgentWebhookInputError extends Error {},
      manageAgentWebhook: async () => ({}),
    },
  });
  const GET = route.GET ?? route.default;
  const pending = GET({ nextUrl: { searchParams: new URLSearchParams("project_id=15") } });
  await waitFor(() => started.length, 2);
  assert.deepEqual([...started].sort(), ["project", "subscription"]);
  assert.deepEqual(subsArgs, { where: { projectId: 15 }, orderBy: { createdAt: "desc" } });
  projectGate.resolve(null);
  subsGate.resolve([{ id: "sub-1", secret: "secret-value", projectId: 15 }]);
  const response = await pending;
  assert.equal(response.status, 404);
  assert.deepEqual(response.body, { success: false, error: "Project not found or access denied" });
});
