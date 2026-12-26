const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const spec = require("../src/generated/openapi.json");

const ORIGIN = "https://app.hypertask.ai";

const proxy = loadModule("src/proxy.ts", {
  "./utils/edgeHelpers": { isValidUser: () => ({ isValid: false, user: null }) },
  "./utils/serverActions": { isMobileDevice: () => false },
  "./utils/helperFunctions/helperFunctions": { canAccessTrialPage: () => true },
  "@/lib/auth/sessionEdge": { verifySessionEdge: async () => null },
  "@/lib/auth/sessionRevocation": { isSessionTokenRevoked: async () => false },
  "@/lib/auth/cookieIdentity": { verifyCookieIdentity: async () => ({ status: "none" }) },
  "@/lib/telemetry/signupAnalytics": { recordServerCapture: () => {} },
}).default;

const { wrapMcpRoute } = loadModule("src/lib/mcp/routeWrapper.ts", {
  "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
  "@/lib/api/refusal": { refusalOf: () => null },
  "@/lib/aiFeedback/automatic": { queueRestFailure: () => {} },
  "@/lib/mcp/auth": {},
  "@/lib/mcp/tasks/agentMutationLeaseAdoption": {},
  "./operationCrashReport": { reportMcpOperationCrash: () => {}, reportUnexplainedMcpServerError: () => {} },
});

const send = (method, path) => proxy(new NextRequest(`${ORIGIN}${path}`, { method }));

async function read(path) {
  let handled = 0;
  const route = wrapMcpRoute(async () => {
    handled += 1;
    return Response.json({ success: true });
  });
  const response = await route(new NextRequest(`${ORIGIN}${path}`));
  return { response, body: await response.json(), handled };
}

for (const [method, path, allow] of [
  ["DELETE", "/api/mcp/projects/1", "OPTIONS, PATCH"],
  ["DELETE", "/api/mcp/tasks/move", "OPTIONS, POST"],
  ["GET", "/api/mcp/pages/create", "OPTIONS, POST"],
  ["PUT", "/api/mcp/tasks/tree", "GET, HEAD, OPTIONS"],
  ["GET", "/api/mcp/agents/create", "OPTIONS, POST"],
  ["PUT", "/api/mcp/agents/agent-1", "DELETE, GET, HEAD, OPTIONS, PATCH, POST"],
  ["DELETE", "/api/v1/inbox/archive/", "OPTIONS, POST"],
]) {
  test(`${method} ${path} answers 405 Problem Details with Allow`, async () => {
    const response = await send(method, path);
    const detail = `Method ${method} not allowed. Allowed: ${allow}`;
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("content-type"), "application/problem+json");
    assert.equal(response.headers.get("allow"), allow);
    assert.ok(response.headers.get("x-cli-latest-version"));
    const { instance, ...body } = await response.json();
    assert.equal(instance.replace(/\/$/, ""), path.replace(/\/$/, ""));
    assert.deepEqual(body, {
      success: false, code: "method_not_allowed", type: "about:blank", title: "Method Not Allowed", status: 405, detail, error: detail,
    });
  });
}

test("OPTIONS on static and parameterized routes answers 204 with Allow", async () => {
  for (const [path, allow] of [["/api/mcp/tasks/move", "OPTIONS, POST"], ["/api/v1/projects/1", "OPTIONS, PATCH"]]) {
    const response = await send("OPTIONS", path);
    assert.equal(response.status, 204, path);
    assert.equal(response.headers.get("allow"), allow, path);
  }
});

test("every documented operation and unknown routes still reach their handlers", async () => {
  const documented = Object.entries(spec.paths)
    .filter(([path]) => path !== "/api/mcp/{notFound}")
    .flatMap(([path, item]) => ["get", "post", "put", "patch", "delete"].filter((method) => item[method]).map((method) => [method.toUpperCase(), path.replace(/\{[^}]+\}/g, "1")]));
  for (const [method, path] of [...documented, ["GET", "/api/mcp/agents/agent-1"], ["DELETE", "/api/mcp/nope"], ["GET", "/api/mcp/projects//labels"]]) {
    const response = await send(method, path);
    assert.equal(response.headers.get("x-middleware-next"), "1", `${method} ${path}`);
  }
});

for (const [path, field] of [
  ["/api/mcp/projects", "zzbogus"],
  ["/api/mcp/inbox/list", "zzbogus"],
  ["/api/v1/projects/15/labels", "zzbogus"],
  ["/api/mcp/hello", "zzbogus"],
  ["/api/mcp/projects/15/members", "zzbogus"],
  ["/api/mcp/agents/agent-1", "zzbogus"],
]) {
  test(`GET ${path}?${field}=1 answers 400 before the handler runs`, async () => {
    const { response, body, handled } = await read(`${path}?${field}=1`);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("content-type"), "application/problem+json");
    assert.equal(body.code, "unknown_query_parameter");
    assert.equal(body.field, field);
    assert.equal(body.type, "about:blank");
    assert.equal(body.instance, path);
    assert.equal(handled, 0);
  });
}

test("the refusal suggests the nearest valid parameter or says there are none", async () => {
  const typo = await read("/api/mcp/tasks/search?q=a&boardid=15");
  assert.equal(typo.body.detail, 'Unknown query parameter "boardid". Did you mean "board_id"?');
  const none = await read("/api/mcp/hello?zzbogus=1");
  assert.equal(none.body.detail, 'Unknown query parameter "zzbogus". This route takes no query parameters.');
});

test("documented, dotted and client-sent parameters are never refused", async () => {
  const documented = Object.entries(spec.paths).flatMap(([path, { get }]) =>
    (get?.parameters ?? []).filter((parameter) => parameter.in === "query").map(({ name }) => `${path.replace(/\{[^}]+\}/g, "1")}?${name}=1`),
  );
  assert.ok(documented.length >= 150, String(documented.length));
  for (const path of [
    ...documented,
    "/api/mcp/projects?filter.updated_since=2026-12-01",
    "/api/mcp/projects/15/sections?filter.section_not=Done",
    "/api/mcp/inbox/list?user_id=6",
    "/api/mcp/tasks/next?project_id=15&cursor=abc",
    "/api/mcp/agents?project_id=15",
  ]) {
    const { response, handled } = await read(path);
    assert.equal(response.status, 200, path);
    assert.equal(handled, 1, path);
  }
});

test("the published spec leaves out the catch-all route", () => {
  assert.equal("/api/mcp/{notFound}" in spec.paths, false);
});
