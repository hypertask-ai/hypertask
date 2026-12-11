const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");

const state = {
  user: null,
  visibilityResult: null,
  agentRow: null,
};

function loadReal(relativePath) {
  return loadModule(relativePath, {
    "@/lib/auth/agentScope": require("./helpers/agent-board-scope.cjs").enforcedScope,
    "@/lib/prisma": { __esModule: true, default: {} },
    "@/lib/mcp/agents/selfJoin": { allowAgentSelfJoin: async () => ({ ok: false, projectId: 0 }) },
    "@/lib/mcp/managementKeyTeamScope": { __esModule: true, agentWithinTeamWhere: () => ({}) },
  }, { cache: new Map() });
}

function loadHandler({ user, visibilityResult, agentRow } = {}) {
  state.user =
    user ?? { user: { id: 6, email: "owner@example.test" }, agentId: null };
  state.visibilityResult =
    visibilityResult ?? { ok: true, visibility: "PRIVATE" };
  state.agentRow = agentRow ?? {
    id: "agent-1",
    displayName: "GLM Dev 1",
    photoURL: null,
    revokedAt: null,
    archivedAt: null,
    runtimeType: "managed",
    mcpTokenHash: null,
    mcpTokenJti: "jti-1",
  };

  return loadModule("src/lib/mcp/agents/lifecycleRequests.ts", {
    "@/lib/agents/visibility": {
      __esModule: true,
      AGENT_VISIBILITIES: ["PRIVATE", "TEAM"],
      isAgentVisibility: (value) => value === "PRIVATE" || value === "TEAM",
      isVisibilityOnlyBody: (body) =>
        Object.values(body).filter((value) => value !== undefined).length ===
          1 && (body.visibility === "PRIVATE" || body.visibility === "TEAM"),
      setOwnedAgentVisibility: async () => state.visibilityResult,
    },
    "@/lib/mcp/agents/delegatedAccess": {
      __esModule: true,
      checkAgentBoardDelegation: async () => null,
    },
    "@/lib/agents/runtimeState": {
      __esModule: true,
      clearAgentRuntimeSnapshot: async () => {},
    },
    "@/lib/mcp/auth": {
      __esModule: true,
      checkMcpRateLimit: async () => null,
      validateMcpAuth: async () => state.user,
      agentTokenCredentialFields: () => ({}),
      createMcpToken: async () => "token",
      managementAgentTokenScope: () => undefined,
    },
    "@/lib/mcp/managementKeyTeamScope": {
      __esModule: true,
      agentWithinTeamWhere: () => ({}),
    },
    "@/lib/prisma": {
      __esModule: true,
      default: { agent: { findFirst: async () => state.agentRow } },
    },
    "@/utils/controllers/agents/boardMembers": {
      __esModule: true,
      getAccessibleAgentBoard: async () => null,
    },
    "./lifecycle": {
      __esModule: true,
      archiveOwnedAgent: async () => {
        throw new Error("not exercised by these tests");
      },
      launchOwnedAgent: async () => {
        throw new Error("not exercised by these tests");
      },
      renameOwnedAgent: async () => {
        throw new Error("not exercised by these tests");
      },
    },
    "./updateBoards": loadReal("src/lib/mcp/agents/updateBoards.ts"),
    "./agentPicture": { __esModule: true },
    "@/lib/flags": { __esModule: true },
  }, { cache: new Map() });
}

function request(body) {
  return new NextRequest("https://app.hypertask.ai/api/mcp/agents/agent-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("a visibility-only patch updates visibility and describes the agent", async () => {
  const { handlePatchAgentRequest } = loadHandler({
    visibilityResult: { ok: true, visibility: "TEAM" },
  });
  const response = await handlePatchAgentRequest(
    request({ visibility: "TEAM" }),
    "agent-1"
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.agent.id, "agent-1");
  assert.equal(body.agent.display_name, "GLM Dev 1");
  assert.equal(body.agent.visibility, "TEAM");
});

test("a team visibility warning passes through with the successful update", async () => {
  const { handlePatchAgentRequest } = loadHandler({
    visibilityResult: {
      ok: true,
      visibility: "TEAM",
      warning: "team-uses-owner-plan",
    },
  });
  const response = await handlePatchAgentRequest(
    request({ visibility: "TEAM" }),
    "agent-1"
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.agent.visibility, "TEAM");
  assert.equal(body.warning, "team-uses-owner-plan");
});

test("a visibility misspelling is a 400 field error", async () => {
  const { handlePatchAgentRequest } = loadHandler();
  const response = await handlePatchAgentRequest(
    request({ visibility: "PUBLIC" }),
    "agent-1"
  );
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.success, false);
  assert.equal(body.code, "invalid_field");
  assert.equal(body.field, "visibility");
});

test("visibility cannot hide extra fields, recognized or not", async () => {
  const { handlePatchAgentRequest } = loadHandler();
  for (const body of [
    { visibility: "TEAM", display_name: "Renamed" },
    { visibility: "TEAM", archived: false },
    { visibility: "TEAM", typo_field: true },
  ]) {
    const response = await handlePatchAgentRequest(request(body), "agent-1");
    assert.equal(response.status, 400, JSON.stringify(body));
    const parsed = await response.json();
    assert.equal(parsed.code, "invalid_field");
  }
});


test("an agent credential may not manage agents", async () => {
  const { handlePatchAgentRequest } = loadHandler({
    user: { user: { id: 6, email: "owner@example.test" }, agentId: "agent-9" },
  });
  const response = await handlePatchAgentRequest(
    request({ visibility: "TEAM" }),
    "agent-1"
  );
  assert.equal(response.status, 403);
});

test("a visibility change for an agent the user does not own is 404", async () => {
  const { handlePatchAgentRequest } = loadHandler({
    visibilityResult: { ok: false, status: 404, error: "Agent does not exist" },
  });
  const response = await handlePatchAgentRequest(
    request({ visibility: "PRIVATE" }),
    "agent-1"
  );
  assert.equal(response.status, 404);
});
