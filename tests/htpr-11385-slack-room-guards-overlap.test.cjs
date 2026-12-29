const assert = require("node:assert/strict");
const test = require("node:test");
const { NextResponse } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const down = new Error("lookup down");

function gatedCalls(names) {
  const started = [];
  const gates = Object.fromEntries(names.map((name) => [name, Promise.withResolvers()]));
  const call = (name) => {
    started.push(name);
    return gates[name].promise;
  };
  return { started, gates, call };
}

function installation({ user = { id: 9 } } = {}) {
  const calls = gatedCalls(["team", "session"]);
  const projectReads = [];
  const updates = [];
  const route = loadModule("src/app/api/slack/installation/route.ts", {
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/auth/getSessionUser": { getSessionUser: () => calls.call("session") },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => user },
    "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: () => calls.call("team") },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId, agentId) => ({ userId, agentId }) },
    "@/utils/controllers/projects/getAllMinimal": { extraMinimalProjectWhere: () => ({}) },
    "@/lib/prisma": {
      default: {
        project: { findFirst: async ({ where }) => { projectReads.push(where.AND.slice(1)); return { id: 15 }; } },
        $queryRaw: async (_strings, ...values) => {
          updates.push(values);
          return [{ defaultProjectId: values[0], slackTeamId: "S", slackTeamName: "N" }];
        },
      },
    },
  });
  const patch = (body) => route.PATCH({ headers: new Headers(), json: async () => body });
  return { ...calls, projectReads, updates, patch };
}

test("installation PATCH overlaps team access with the session and scopes the project to the acting agent", async () => {
  const { patch, started, gates, projectReads, updates } = installation();
  const pending = patch({ teamId: "team", defaultProjectId: 15 });
  await tick();
  assert.deepEqual(started.toSorted(), ["session", "team"]);
  gates.session.resolve({ userId: 9, agentId: "agent-1" });
  await tick();
  assert.deepEqual([projectReads, updates], [[], []]);
  gates.team.resolve(true);
  assert.equal((await pending).status, 200);
  assert.deepEqual(projectReads, [[{ userId: 9, agentId: "agent-1" }, { id: 15, teamId: "team" }]]);
  assert.deepEqual(updates, [[15, "team"]]);
});

for (const [label, options, teamId, status, error] of [
  ["signed-out", { user: null }, "team", 401, "Unauthorized"],
  ["missing team", {}, "", 400, "teamId required"],
  ["denied team", {}, "team", 403, "Team access denied"],
]) {
  test(`installation PATCH ${label} refusal beats a session failure`, async () => {
    const { patch, gates, projectReads, updates } = installation(options);
    const pending = patch({ teamId, defaultProjectId: 15 });
    await tick();
    gates.session.reject(down);
    gates.team.resolve(false);
    const response = await pending;
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
    assert.deepEqual([projectReads, updates], [[], []]);
  });
}

test("installation PATCH writes nothing when the session lookup fails for an allowed team", async () => {
  const { patch, gates, projectReads, updates } = installation();
  const pending = patch({ teamId: "team", defaultProjectId: 15 });
  const rejected = assert.rejects(pending, down);
  await tick();
  gates.team.resolve(true);
  gates.session.reject(down);
  await rejected;
  assert.deepEqual([projectReads, updates], [[], []]);
});

for (const [defaultProjectId, allowed, status, written] of [
  [null, true, 200, [[null, "team"]]],
  ["nope", true, 400, []],
  ["nope", false, 403, []],
]) {
  test(`installation PATCH with project ${defaultProjectId} and team access ${allowed} returns ${status} without a session read`, async () => {
    const { patch, started, gates, updates } = installation();
    gates.team.resolve(allowed);
    assert.equal((await patch({ teamId: "team", defaultProjectId })).status, status);
    assert.deepEqual(started, ["team"]);
    assert.deepEqual(updates, written);
  });
}

function room() {
  const calls = gatedCalls(["room", "role"]);
  const replies = [];
  const route = loadModule("src/app/api/mcp/chat/rooms/[roomId]/messages/route.ts", {
    "@/lib/api/problemDetails": { internalServerProblem: () => NextResponse.json({}, { status: 500 }) },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: () => calls.call("role") },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (run) => run,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 7 }, agentId: "agent-1", teamScope: null }),
    },
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: (_options, run) => run() },
    "@/lib/agents/roomAccess": { loadAgentTokenRoom: () => calls.call("room") },
    "@/lib/agents/roomService": {
      AgentRoomError: class extends Error {},
      createAgentRoomReply: async ({ text }) => { replies.push(text); return { message: { id: "m2" } }; },
      listAgentRoom: async () => ({ messages: [] }),
    },
  });
  const send = (method) => route[method]({ json: async () => ({ text: "Hi" }) }, { params: Promise.resolve({ roomId: "room-1" }) });
  return { ...calls, replies, send };
}

const refusal = () => NextResponse.json({ code: "insufficient_scope" }, { status: 403 });

for (const [label, found, settleRole, status, replied] of [
  ["replies once both checks pass", { projectId: 15 }, (gate) => gate.resolve(null), 200, ["Hi"]],
  ["refuses a read-role agent", { projectId: 15 }, (gate) => gate.resolve(refusal()), 403, []],
  ["hides a missing room before the role refusal", null, (gate) => gate.resolve(refusal()), 404, []],
  ["hides a missing room before a role failure", null, (gate) => gate.reject(down), 404, []],
]) {
  test(`room POST overlaps its checks and ${label}`, async () => {
    const { send, started, gates, replies } = room();
    const pending = send("POST");
    await tick();
    assert.deepEqual(started, ["room", "role"]);
    settleRole(gates.role);
    await tick();
    assert.deepEqual(replies, []);
    gates.room.resolve(found);
    assert.equal((await pending).status, status);
    assert.deepEqual(replies, replied);
  });
}

test("room GET never checks the write role", async () => {
  const { send, started, gates } = room();
  gates.room.resolve({ projectId: 15 });
  assert.equal((await send("GET")).status, 200);
  assert.deepEqual(started, ["room"]);
});
