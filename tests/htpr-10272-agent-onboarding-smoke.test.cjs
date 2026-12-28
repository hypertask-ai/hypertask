const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const expected = {
  error: "Agents cannot create other agents",
  command: 'hypertask login --name "<agent-name>"',
  recoveryUrl: "https://app.hypertask.ai/agents",
};

function loadCreateModule({ validateManagementOrSessionAuth = async () => null, validateMcpAuth = async () => null } = {}) {
  const stubs = new Proxy({}, {
    has: () => true,
    get: (_target, request) => {
      if (request === "@/lib/mcp/auth") {
        return {
          checkMcpRateLimit: async () => null,
          validateManagementOrSessionAuth,
          validateMcpAuth,
          createMcpToken: () => "minted-token",
          managementAgentTokenScope: () => undefined,
          agentTokenCredentialFields: () => ({ mcpTokenHash: "hash", mcpTokenJti: "jti" }),
        };
      }
      if (request === "@/lib/mcp/fieldError") return { buildFieldError: () => ({}) };
      if (request === "@/lib/mcp/parseInt32Id") return require("./task-route-loader.cjs").load("src/lib/mcp/parseInt32Id.ts", {});
      if (request === "@/lib/mcp/managementPermissions") return { hasManagementWritePermission: () => true };
      if (request === "@/lib/mcp/managementKeyTeamScope") return { agentWithinTeamWhere: () => ({}) };
      if (request === "@/lib/agents/crossTeam") return { crossTeamAgentsEnabled: async () => false };
      if (request === "@/lib/prisma") return {};
      if (request === "@/utils/controllers/agents/boardMembers") return { getAccessibleAgentBoard: async () => null };
      if (request === "@/utils/controllers/agents/teamScope") return { canAttachAgentToTeam: () => true, getAgentTeamId: () => null };
      if (request === "@/utils/controllers/agents/ensureDefaultTeamAgent") return { lockTeamAgentSeed: async () => {} };
      return require(request);
    },
  });
  return loadModule("src/lib/mcp/agents/create.ts", stubs, { cache: new Map() });
}

const agentCaller = async () => ({ user: { id: 6, email: "a@b.com" }, agentId: "agent-caller" });

for (const route of ["management", "mcp"]) {
  test(`an agent token on the ${route} route is refused with the login recovery steps`, async () => {
    const { handleCreateAgentRequest } = loadCreateModule({ validateMcpAuth: agentCaller });
    const response = await handleCreateAgentRequest({}, route);
    assert.equal(response.status, 403);
    const body = await response.json();
    assert.equal(body.success, false);
    assert.equal(body.error, expected.error);
    assert.equal(body.command, expected.command);
    assert.equal(body.recoveryUrl, expected.recoveryUrl);
    assert.match(body.message, /--management-key/);
  });
}

test("a missing or invalid token still answers 401, never the agent refusal", async () => {
  const { handleCreateAgentRequest } = loadCreateModule();
  const response = await handleCreateAgentRequest({}, "management");
  assert.equal(response.status, 401);
  const body = await response.json();
  assert.equal(body.error, "Unauthorized. Invalid or missing authentication token.");
  assert.equal(body.command, undefined);
});

test("the production smoke proves hello, nested-create 403 and a flag-gated self-join, then deletes the agent", () => {
  const spec = fs.readFileSync(path.resolve(__dirname, "../e2e/smoke/prod.spec.ts"), "utf8");
  const start = spec.indexOf("@id:agent-onboarding-lifecycle");
  assert.ok(start > 0, "the smoke test is tagged @id:agent-onboarding-lifecycle");
  const smoke = spec.slice(start, spec.indexOf("\n})\n", start));
  assert.doesNotMatch(smoke, /BROWSER_SMOKE_PR/, "the clean-room pass must run on production, not only PR previews");
  assert.match(smoke, /\{ request, baseURL \}/);
  assert.match(smoke, /cleanRoom\('\/api\/mcp\/hello'\)/);
  assert.match(smoke, /expect\(nested\.status[^)]*\)\.toBe\(403\)/);
  assert.match(smoke, /request\.get\('\/api\/flags'\)/);
  assert.match(smoke, /const selfJoinEnabled = flags\['htpr-10265-agent-self-join'\] === true/);
  assert.match(smoke, /cleanRoom\(`\/api\/mcp\/projects\/\$\{boardId\}\/members`/);
  assert.match(
    smoke,
    /if \(selfJoinEnabled\) \{[\s\S]*?\.toBe\(200\)[\s\S]*?\} else \{[\s\S]*?\.toBe\(403\)/,
    "self-join must pass when the flag is on for the user and 403 when it is off",
  );
  assert.match(smoke, /finally \{[\s\S]*request\.delete\(`\/api\/agents\/\$\{agent\.id\}`\)/);
});
