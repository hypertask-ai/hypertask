const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadProxy() {
  return loadModule("src/proxy.ts", {
    "./utils/edgeHelpers": { isValidUser: () => ({ isValid: false, user: null }) },
    "./utils/serverActions": { isMobileDevice: () => false },
    "./utils/helperFunctions/helperFunctions": { canAccessTrialPage: () => true },
    "@/lib/auth/sessionEdge": { verifySessionEdge: async () => null },
    "@/lib/auth/sessionRevocation": { isSessionTokenRevoked: async () => false },
    "@/lib/auth/cookieIdentity": { verifyCookieIdentity: async () => ({ status: "none" }) },
    "@/lib/telemetry/signupAnalytics": { recordServerCapture: () => {} },
  }).default;
}

const proxy = loadProxy();

test("unsupported methods on MCP collection routes return 405 Problem Details with Allow", async () => {
  const cases = [
    { path: "/api/mcp/projects", method: "DELETE", allow: "GET, HEAD, OPTIONS" },
    { path: "/api/mcp/tasks", method: "PUT", allow: "GET, HEAD, OPTIONS" },
    { path: "/api/mcp/comments", method: "DELETE", allow: "GET, HEAD, OPTIONS, POST" },
    { path: "/api/mcp/inbox/list", method: "POST", allow: "GET, HEAD, OPTIONS" },
    { path: "/api/v1/projects", method: "DELETE", allow: "GET, HEAD, OPTIONS" },
  ];
  for (const item of cases) {
    const res = await proxy(new NextRequest(`https://app.hypertask.ai${item.path}`, { method: item.method }));
    assert.equal(res.status, 405, `${item.method} ${item.path}`);
    assert.equal(res.headers.get("content-type"), "application/problem+json");
    assert.equal(res.headers.get("allow"), item.allow);
    const body = await res.json();
    assert.equal(body.status, 405);
    assert.equal(body.code, "method_not_allowed");
    assert.equal(body.title, "Method Not Allowed");
    assert.equal(body.type, "about:blank");
    assert.equal(body.instance, item.path);
  }
});

test("OPTIONS returns 204 with Allow and supported methods pass through", async () => {
  const opt = await proxy(new NextRequest("https://app.hypertask.ai/api/mcp/projects", { method: "OPTIONS" }));
  assert.equal(opt.status, 204);
  assert.equal(opt.headers.get("allow"), "GET, HEAD, OPTIONS");

  const getRes = await proxy(new NextRequest("https://app.hypertask.ai/api/mcp/projects", { method: "GET" }));
  assert.equal(getRes.headers.get("x-middleware-next"), "1");
});
