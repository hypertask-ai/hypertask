const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function harness({ session = { userId: 7, agentId: null }, missing = false, runtimeType = "NATIVE" } = {}) {
  const calls = [];
  const agent = { id: "target-agent", userId: 7, runtimeType, revokedAt: null, archivedAt: null,
    permissions: { role: "admin", projectIds: [15], postsToImportant: true } };
  const db = { agent: {
    findFirst: async ({ where }) => { calls.push(["read", where]); return missing ? null : agent; },
    update: async ({ where, data }) => { calls.push(["write", where, data]); Object.assign(agent, data); return agent; },
    findUniqueOrThrow: async () => agent,
  } };
  db.$transaction = async (run) => run(db);
  db.$executeRaw = async (_sql, value, id) => {
    assert.equal(id, agent.id);
    agent.permissions = { ...agent.permissions, postsToImportant: value };
  };
  const visibility = loadModule("src/lib/agents/visibility.ts", { "@/lib/prisma": { default: db } });
  const { PATCH } = loadModule("src/app/api/agents/[agentId]/route.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => session },
    "@/lib/auth/agentScope": { withAgentScopeRequest: async (_request, run) => run() },
    "@/lib/auth/agentTeamScope": {},
    "@/utils/controllers/agents/changeTeamAgentRole": { changeTeamAgentRole: async (...args) => {
      calls.push(["role", ...args]); return { ok: true, agent: { id: agent.id, role: args[3] } };
    } },
    "@/lib/mcp/auth": { agentTokenCredentialFields: () => ({ mcpTokenJti: null }) },
    "@/lib/aiModelOptions": { getAiModelOptionById: (id) => ["allowed", "blocked"].includes(id) ? { id } : null },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/nativeAgent/modelPin": { UNPINNABLE_MODEL_OPTION_IDS: new Set(["blocked"]) },
    "@/lib/agents/working": {},
    "@/lib/agents/ownedSlugs": { resolveOwnedAgent: async () => null, ownedAgentSlugs: async () => new Map() },
    "@/lib/agents/slug": { looksLikeAgentId: () => true },
    "@/lib/agents/poolScope": {},
    "@/lib/agents/runtimeState": { clearAgentRuntimeSnapshot: async () => calls.push(["clear-runtime"]) },
    "@/lib/mcp/agents/ownedAgents": {},
    "@/lib/agents/boardAccess": {},
    "@/lib/agents/crossTeam": {},
    "@/lib/agents/visibility": { ...visibility, setOwnedAgentVisibility: async (id, userId, value) => {
      calls.push(["visibility", id, userId, value]);
      return { ok: true, visibility: value, warning: "team-uses-owner-plan" };
    } },
  });
  const request = async (body, malformed = false) => {
    const response = await PATCH({ headers: new Headers(), json: async () => {
      if (malformed) throw new SyntaxError();
      return body;
    } }, { params: Promise.resolve({ agentId: agent.id }) });
    return { status: response.status, body: await response.json() };
  };
  return { request, calls, agent };
}

async function expectError(h, body, status, error, malformed = false) {
  assert.deepEqual(await h.request(body, malformed), { status, body: { success: false, error } });
  assert.equal(h.calls.some(([kind]) => ["write", "role", "visibility", "clear-runtime"].includes(kind)), false);
}

test("PATCH rejects malformed and non-object JSON, after authentication", async () => {
  for (const body of [null, [], "name", 42, true]) await expectError(harness(), body, 400, "Invalid JSON");
  await expectError(harness(), {}, 400, "Invalid JSON", true);
  const h = harness({ session: null });
  await expectError(h, null, 401, "Unauthorized", true);
  assert.deepEqual(h.calls, []);
});

test("PATCH preserves all detail fields, normalization, nullable resets and permission scopes", async () => {
  const h = harness({ session: { userId: 7, agentId: "acting-agent" } });
  const result = await h.request({ displayName: " Helper ", photoURL: " https://photo.test/a ",
    prompt: " instructions ", modelOptionId: "allowed", archived: true, postsToImportant: false });
  assert.equal(result.status, 200);
  assert.equal(result.body.agent.postsToImportant, false);
  assert.deepEqual(h.calls.find(([kind]) => kind === "read"), ["read", { id: "target-agent", userId: 7 }]);
  assert.deepEqual(h.agent.permissions, { role: "admin", projectIds: [15], postsToImportant: false });
  assert.deepEqual([h.agent.displayName, h.agent.photoURL, h.agent.prompt, h.agent.modelOptionId],
    ["Helper", "https://photo.test/a", "instructions", "allowed"]);
  assert.ok(h.agent.archivedAt instanceof Date);
  assert.equal((await h.request({ photoURL: null, prompt: null, modelOptionId: null, archived: false })).status, 200);
  assert.deepEqual([h.agent.photoURL, h.agent.prompt, h.agent.modelOptionId, h.agent.archivedAt], [null, null, null, null]);
  assert.equal((await h.request({ prompt: "   ", photoURL: "   " })).status, 200);
  assert.equal(h.agent.prompt, null);
});

test("PATCH keeps exact field errors and performs no writes", async () => {
  const cases = [
    [{}, "No valid fields to update"], [{ unknown: true }, "No valid fields to update"],
    [{ archived: null }, "Invalid archived"], [{ displayName: " " }, "Invalid displayName"],
    [{ displayName: "x".repeat(201) }, "Invalid displayName"], [{ displayName: 3 }, "Invalid displayName"],
    [{ photoURL: false }, "Invalid photoURL"], [{ prompt: 3 }, "Invalid prompt"],
    [{ prompt: "x".repeat(8001) }, "Instructions are too long (max 8000 chars)"],
    [{ modelOptionId: 3 }, "Unknown model"], [{ modelOptionId: "missing" }, "Unknown model"],
    [{ modelOptionId: "blocked" }, "Unknown model"], [{ postsToImportant: "false" }, "Invalid postsToImportant"],
    [{ revoke: "true" }, "Invalid revoke"], [{ revoked: null }, "Invalid revoked"],
  ];
  for (const [body, error] of cases) await expectError(harness(), body, 400, error);
  await expectError(harness({ runtimeType: "EXTERNAL" }), { prompt: 3 }, 400, "Only native agents accept instructions");
  await expectError(harness({ runtimeType: "EXTERNAL" }), { modelOptionId: null }, 400, "Only native agents run on a pinned model");
  await expectError(harness({ missing: true }), { archived: "bad" }, 404, "Agent does not exist");
});

test("PATCH preserves role-only updates and agent-token denial before validation or ownership reads", async () => {
  for (const role of ["read", "write", "admin"]) {
    const h = harness();
    assert.deepEqual(await h.request({ role, teamId: " team " }),
      { status: 200, body: { success: true, agent: { id: "target-agent", role } } });
    assert.deepEqual(h.calls, [["role", 7, "team", "target-agent", role]]);
  }
  for (const body of [{ role: "owner", teamId: "team" }, { role: "read" }, { teamId: 3 },
    { role: "read", teamId: " " }, { role: "read", teamId: "team", displayName: "Name" }]) {
    await expectError(harness(), body, 400, "A valid role and teamId are required");
    const h = harness({ session: { userId: 7, agentId: "acting-agent" } });
    await expectError(h, body, 403, "Agent tokens cannot change agent roles");
    assert.deepEqual(h.calls, []);
  }
});

test("PATCH preserves visibility-only updates, warnings and mixed-body rejection", async () => {
  for (const visibility of ["PRIVATE", "TEAM"]) {
    const h = harness();
    assert.deepEqual(await h.request({ visibility }), { status: 200, body: { success: true,
      agent: { id: "target-agent", visibility }, warning: "team-uses-owner-plan" } });
    assert.deepEqual(h.calls[1], ["visibility", "target-agent", 7, visibility]);
  }
  for (const body of [{ visibility: "public" }, { visibility: null }, { visibility: "TEAM", revoked: true }]) {
    await expectError(harness(), body, 400, "Invalid visibility");
  }
  await expectError(harness({ missing: true }), { visibility: "public" }, 404, "Agent does not exist");
});

test("PATCH preserves revoke aliases, explicit enable and runtime invalidation", async () => {
  for (const body of [{ revoke: true }, { revoked: true }]) {
    const h = harness();
    assert.equal((await h.request(body)).status, 200);
    assert.ok(h.agent.revokedAt instanceof Date);
    assert.ok(h.calls.some(([kind]) => kind === "clear-runtime"));
  }
  const h = harness();
  assert.equal((await h.request({ revoked: false })).status, 200);
  assert.equal(h.agent.revokedAt, null);
  assert.equal(h.calls.some(([kind]) => kind === "write"), false);
});
