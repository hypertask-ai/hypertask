const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const stubs = {};

function stubModule(relativePath, exports) {
  stubs[`@/${relativePath.replace(/^src\//, "").replace(/\.ts$/, "")}`] = exports;
}

const teamContext = {
  user: { id: 42, email: "owner@example.test" },
  agentId: null,
  management: {
    keyId: "1",
    teamId: "team-a",
    permissions: { management: ["read", "write"] },
  },
};
let accountCalls = 0;

stubModule("src/lib/mcp/auth.ts", {
  checkMcpRateLimit: async () => null,
  createUnauthorizedResponse: () =>
    Response.json({ success: false }, { status: 401 }),
  validateManagementOrSessionAuth: async () => teamContext,
});
stubModule("src/lib/mcp/accountTokens.ts", {
  InvalidAccountMcpTokenError: class extends Error {},
  mintAccountMcpToken: () => {
    accountCalls += 1;
  },
  revokeAccountMcpToken: async () => {
    accountCalls += 1;
  },
});
stubModule("src/lib/mcp/idempotency/idempotentResponse.ts", {
  withIdempotentResponse: (_write, run) => run(),
});
stubModule("src/lib/mcp/connections.ts", {
  listOwnedConnections: async () => {
    accountCalls += 1;
    return [];
  },
});
stubModule("src/app/api/ai/_lib/managedGatewayKeys.ts", {
  MANAGED_TEAM_GATEWAY_PROVIDER: "vercel-ai-gateway",
});
stubModule("src/lib/crypto/byokCipher.ts", {
  decryptByokSecret: () => "",
  encryptByokSecret: () => "",
});
stubModule("src/lib/prisma.ts", {
  default: new Proxy(
    {},
    {
      get() {
        accountCalls += 1;
        throw new Error("account-wide database access must not run");
      },
    },
  ),
});

const tokens = loadModule("src/lib/mcp/operations/admin/tokens/operation.ts", stubs, { cache: new Map() });
const connections = loadModule("src/lib/mcp/operations/admin/connections/operation.ts", stubs, { cache: new Map() });
const gateway = loadModule("src/app/api/mcp/admin/team-gateway-keys/route.ts", stubs, { cache: new Map() });

function request(method, body) {
  return new NextRequest("https://app.hypertask.ai/api/mcp/admin/test", {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test("team keys cannot reach account-wide token, connection, or gateway routes", async () => {
  accountCalls = 0;
  const responses = [
    await tokens.POST(request("POST", { expires_in_days: 1 })),
    await tokens.DELETE(request("DELETE", { revoke_all: true })),
    await connections.GET(request("GET")),
    await gateway.GET(request("GET")),
    await gateway.POST(request("POST", { targets: [] })),
  ];

  assert.deepEqual(
    responses.map((response) => response.status),
    [403, 403, 403, 403, 403],
  );
  assert.equal(accountCalls, 0);
});
