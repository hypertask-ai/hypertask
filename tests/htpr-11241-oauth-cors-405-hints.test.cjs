const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const ORIGIN = "https://app.hypertask.ai";
const CORS_FLAG = "htpr-11241-oauth-metadata-cors";
const REFUSAL_FLAG = "htpr-11255-oauth-discovery-405";
const MCP_REFUSAL_FLAG = "htpr-11407-oauth-mcp-resource-405";
const PREFLIGHT_FLAG = "htpr-11436-oauth-resource-preflight";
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

test("authorization-server metadata is readable from any origin while its flag is on", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const [isFeatureEnabled, origin, methods] of [
    [async (key) => key === CORS_FLAG, "*", "GET, OPTIONS"],
    [async () => { throw new Error("database unavailable"); }, null, null],
    [async () => false, null, null],
  ]) {
    const route = discovery(isFeatureEnabled);
    for (const [response, status] of [[await route.OPTIONS(), 204], [await route.GET(), 200]]) {
      assert.equal(response.status, status);
      assert.equal(response.headers.get("access-control-allow-origin"), origin);
      assert.equal(response.headers.get("access-control-allow-methods"), methods);
      if (origin) assert.match(response.headers.get("access-control-allow-headers"), /Content-Type, Authorization/);
    }
  }
});

for (const [name, file] of [
  ["oauth-authorization-server", "src/app/.well-known/oauth-authorization-server/route.ts"],
  ["oauth-protected-resource", "src/app/.well-known/oauth-protected-resource/route.ts"],
  ["oauth-protected-resource/mcp", "src/app/.well-known/oauth-protected-resource/mcp/route.ts"],
]) {
  test(`wrong methods on ${name} answer 405 Problem Details with Allow, CORS and a request id`, async () => {
    const route = loadModule(file, { "@/lib/flags": stubFlags({ [CORS_FLAG]: true, [REFUSAL_FLAG]: true, [MCP_REFUSAL_FLAG]: true }) });
    const pathname = `/.well-known/${name}`;
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await route[method](new Request(`${ORIGIN}${pathname}`, { method, headers: { "x-request-id": "req-11255" } }));
      assert.equal(response.status, 405);
      assert.equal(response.headers.get("content-type"), "application/problem+json");
      assert.equal(response.headers.get("allow"), "GET, HEAD, OPTIONS");
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
      assert.equal(response.headers.get("x-request-id"), "req-11255");
      const body = await response.json();
      assert.deepEqual([body.code, body.status, body.instance], ["method_not_allowed", 405, pathname]);
      assert.match(body.detail, new RegExp(`Method ${method} not allowed`));
    }
  });

  test(`wrong methods on ${name} keep the empty 405 while the flag is off or unreadable`, async (t) => {
    t.mock.method(console, "warn", () => {});
    const ownFlag = name.endsWith("/mcp") ? MCP_REFUSAL_FLAG : REFUSAL_FLAG;
    for (const refusal of [false, () => { throw new Error("database unavailable"); }]) {
      const flags = { [CORS_FLAG]: true, [REFUSAL_FLAG]: true, [MCP_REFUSAL_FLAG]: true, [ownFlag]: refusal };
      const route = loadModule(file, { "@/lib/flags": stubFlags(flags) });
      const response = await route.POST(new Request(`${ORIGIN}/.well-known/${name}`, { method: "POST" }));
      assert.deepEqual([response.status, await response.text(), response.headers.get("allow")], [405, "", null]);
    }
  });
}

for (const file of ["route.ts", "mcp/route.ts"]) {
  test(`the protected-resource preflight in ${file} allows MCP-Protocol-Version only while its flag is readable and on`, async (t) => {
    t.mock.method(console, "warn", () => {});
    for (const [flag, allowed] of [
      [true, "Content-Type, Authorization, Accept, MCP-Protocol-Version"],
      [false, "Content-Type, Authorization"],
      [() => { throw new Error("database unavailable"); }, "Content-Type, Authorization"],
    ]) {
      const route = loadModule(`src/app/.well-known/oauth-protected-resource/${file}`, { "@/lib/flags": stubFlags({ [PREFLIGHT_FLAG]: flag }) });
      const response = await route.OPTIONS();
      assert.equal(response.status, 204);
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
      assert.equal(response.headers.get("access-control-allow-methods"), "GET, OPTIONS");
      assert.equal(response.headers.get("access-control-allow-headers"), allowed);
    }
  });
}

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

test("the committed method table matches the route files and covers every export shape", async () => {
  const { buildApiRouteMethods } = await import("../scripts/generate-api-route-methods.mjs");
  const table = buildApiRouteMethods();
  assert.deepEqual(require("../src/generated/api-route-methods.json"), table, "Run node scripts/generate-api-route-methods.mjs");
  assert.deepEqual(table["/api/ai/generate-board"].methods, ["POST"]);
  assert.deepEqual(table["/api/tasks/single"].methods, METHODS);
  assert.deepEqual(table["/api/admin/announcements/getAnnouncements"].methods, METHODS);
  assert.deepEqual(table["/api/queues/inboxQueue"].methods, METHODS);
  assert.deepEqual(table["/api/stripe/webhook"].methods, []);
  assert.deepEqual(table["/api/agents/{agentId}"].methods, ["GET", "PATCH", "DELETE"]);
  assert.equal(Object.keys(table).some((route) => route.startsWith("/api/mcp/") || route.includes("[")), false);
});

test("a tool and the actions behind it agree on their hints", () => {
  const { TOOL_ANNOTATIONS, resolveToolAnnotations } = loadModule("src/lib/mcp-server/tool-annotations.ts");
  const { CONSOLIDATED_TOOL_DESCRIPTIONS } = loadModule("src/lib/mcp-server/config/consolidated-descriptions.ts");
  for (const { name, actions } of CONSOLIDATED_TOOL_DESCRIPTIONS) {
    const behind = Object.values(actions).some(({ tool }) => TOOL_ANNOTATIONS[tool].openWorldHint);
    assert.equal(behind, resolveToolAnnotations(name).openWorldHint, name);
    if (TOOL_ANNOTATIONS[name]) assert.deepEqual({ ...TOOL_ANNOTATIONS[name] }, resolveToolAnnotations(name), name);
  }
});
