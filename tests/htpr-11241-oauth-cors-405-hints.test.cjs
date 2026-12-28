const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const ORIGIN = "https://app.hypertask.ai";
const CORS_FLAG = "htpr-11126-oauth-input-cors";
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"];

const discovery = (isFeatureEnabled) => loadModule("src/app/.well-known/oauth-authorization-server/route.ts", {
  "@/lib/flags": { isFeatureEnabled, isFeatureEnabledForEveryone: async () => false },
});

const proxy = loadModule("src/proxy.ts", {
  "./utils/edgeHelpers": { isValidUser: () => ({ isValid: false, user: null }) },
  "./utils/serverActions": { isMobileDevice: () => false },
  "./utils/helperFunctions/helperFunctions": { canAccessTrialPage: () => true },
  "@/lib/auth/sessionEdge": { verifySessionEdge: async () => null },
  "@/lib/auth/sessionRevocation": { isSessionTokenRevoked: async () => false },
  "@/lib/auth/cookieIdentity": { verifyCookieIdentity: async () => ({ status: "none" }) },
  "@/lib/telemetry/signupAnalytics": { recordServerCapture: () => {} },
}).default;
const send = (method, pathname) => proxy(new NextRequest(`${ORIGIN}${pathname}`, { method }));

function assertOpenCors(response) {
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("access-control-allow-methods"), "GET, OPTIONS");
  assert.match(response.headers.get("access-control-allow-headers"), /Content-Type, Authorization/);
}

test("authorization-server metadata is readable from any origin, even when the flag lookup fails", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const flags of [async (key) => key === CORS_FLAG, async () => { throw new Error("database unavailable"); }]) {
    const route = discovery(flags);
    const preflight = await route.OPTIONS();
    assert.equal(preflight.status, 204);
    assertOpenCors(preflight);
    const response = await route.GET();
    assert.equal(response.status, 200);
    assertOpenCors(response);
    assert.match((await response.json()).token_endpoint, /\/oauth\/token$/);
  }
});

test("authorization-server metadata sends no CORS headers when the flag is off", async () => {
  const route = discovery(async () => false);
  for (const response of [await route.OPTIONS(), await route.GET()]) {
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  }
});

for (const [method, pathname, allow] of [
  ["PUT", "/api/ai/generate-board", "OPTIONS, POST"],
  ["DELETE", "/api/agent-rooms", "GET, HEAD, OPTIONS, POST"],
  ["PUT", "/api/customFields", "DELETE, GET, HEAD, OPTIONS, PATCH, POST"],
  ["PUT", "/api/agents/agent-1/activity", "GET, HEAD, OPTIONS"],
  ["GET", "/api/errors", "OPTIONS, POST"],
  ["GET", "/api/auth/verify-email-token", "OPTIONS, POST"],
  ["GET", "/oauth/token", "OPTIONS, POST"],
]) {
  test(`${method} ${pathname} answers 405 Problem Details with Allow and a request id`, async () => {
    const response = await send(method, pathname);
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("content-type"), "application/problem+json");
    assert.equal(response.headers.get("allow"), allow);
    assert.ok(response.headers.get("x-request-id"));
    const body = await response.json();
    assert.equal(body.code, "method_not_allowed");
    assert.equal(body.instance, pathname);
    for (const accepted of allow.split(", ")) {
      assert.equal((await send(accepted, pathname)).headers.get("x-middleware-next"), "1", accepted);
    }
  });
}

test("catch-all, Pages Router and unknown API routes keep answering for themselves", async () => {
  for (const pathname of ["/api/auth/sign-in/email", "/api/comments/create", "/api/nope"]) {
    for (const method of METHODS) {
      assert.equal((await send(method, pathname)).headers.get("x-middleware-next"), "1", `${method} ${pathname}`);
    }
  }
});

test("the build writes a method table that covers every export shape", async () => {
  const { buildApiRouteMethods } = await import("../scripts/generate-api-route-methods.mjs");
  const table = buildApiRouteMethods();
  assert.deepEqual(table["/api/ai/generate-board"].methods, ["POST"]);
  assert.deepEqual(table["/api/tasks/single"].methods, METHODS);
  assert.deepEqual(table["/api/queues/inboxQueue"].methods, METHODS);
  assert.deepEqual(table["/api/comments/create"].methods, []);
  assert.deepEqual(table["/api/agents/{agentId}"].methods, ["GET", "PATCH", "DELETE"]);
  assert.equal(Object.keys(table).some((route) => route.startsWith("/api/mcp/") || route.includes("[")), false);
});

test("a tool and the actions behind it agree on the open-world hint", () => {
  const { TOOL_ANNOTATIONS, resolveToolAnnotations } = loadModule("src/lib/mcp-server/tool-annotations.ts");
  const { CONSOLIDATED_TOOL_DESCRIPTIONS } = loadModule("src/lib/mcp-server/config/consolidated-descriptions.ts");
  for (const { name, actions } of CONSOLIDATED_TOOL_DESCRIPTIONS) {
    const behind = Object.values(actions).some(({ tool }) => TOOL_ANNOTATIONS[tool].openWorldHint);
    assert.equal(behind, resolveToolAnnotations(name).openWorldHint, name);
  }
});
