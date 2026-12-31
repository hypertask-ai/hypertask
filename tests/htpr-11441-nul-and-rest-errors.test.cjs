const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const ORIGIN = "https://app.hypertask.ai";
const { wrapMcpRoute } = loadModule("src/lib/mcp/routeWrapper.ts", {
  "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
  "@/lib/api/refusal": { refusalOf: () => null },
  "@/lib/aiFeedback/automatic": { queueRestFailure: () => {} },
  "@/lib/mcp/auth": {},
  "@/lib/mcp/tasks/agentMutationLeaseAdoption": {},
  "./operationCrashReport": { reportMcpOperationCrash: () => {}, reportUnexplainedMcpServerError: () => {} },
});

async function send(path, init, handler = async () => Response.json({ success: true })) {
  let handled = 0;
  const response = await wrapMcpRoute((request) => {
    handled += 1;
    return handler(request);
  })(new NextRequest(`${ORIGIN}${path}`, init));
  return { response, handled, body: await response.json() };
}

function assertNulRefusal({ response, handled, body }, field) {
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("content-type"), "application/problem+json");
  assert.ok(response.headers.get("x-request-id"));
  assert.deepEqual([body.code, body.field, body.detail, handled], ["invalid_field", field, `${field} must not contain a NUL character`, 0]);
}

test("a NUL in any query value or name answers 400 before the handler runs", async () => {
  assertNulRefusal(await send("/api/mcp/projects?query=a%00b"), "query");
  assertNulRefusal(await send("/api/mcp/tasks/search?q=%00"), "q");
  assertNulRefusal(await send("/api/mcp/tasks/move?no%00te=x", { method: "POST" }), "note");
});

test("a NUL anywhere in a JSON body answers 400 whatever the content type says", async () => {
  const json = { "Content-Type": "application/json" };
  for (const [payload, field, headers] of [
    [{ project_id: 15, title: "a\0b" }, "title", json],
    [{ project_id: 15, title: "a\0b", dry_run: true }, "title", json],
    [{ project_id: 15, title: "a\0b" }, "title", undefined],
    [{ updates: [{ title: "ok" }, { title: "\0" }] }, "updates[1].title", json],
    [{ meta: { "k\0ey": 1 } }, "meta.key", json],
  ]) {
    assertNulRefusal(await send("/api/mcp/tasks/create", { method: "POST", headers, body: JSON.stringify(payload) }), field);
  }
});

test("clean, escaped and invalid bodies still reach the handler unread", async () => {
  const echo = async (request) => Response.json({ text: await request.text() });
  for (const text of ['{"title":"ok"}', String.raw`{"title":"the text \\u0000"}`, String.raw`{"title":"\u0000"`]) {
    const { body, handled } = await send("/api/mcp/tasks/create", { method: "POST", body: text }, echo);
    assert.deepEqual([body.text, handled], [text, 1]);
  }
});

test("an unexpected error answers a 500 problem with the request id and no internals", async () => {
  const { response, body } = await send("/api/mcp/projects", { headers: { "X-Request-Id": "req-11441" } }, async () => { throw new Error("secret table"); });
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("content-type"), "application/problem+json");
  assert.equal(response.headers.get("x-request-id"), "req-11441");
  const detail = "An unexpected internal error occurred.";
  assert.deepEqual(body, { success: false, code: "internal_error", type: "about:blank", title: "Internal Server Error", status: 500, detail, instance: "/api/mcp/projects", error: detail });
});

test("every 401 carries a bearer challenge and a specific one is kept", async () => {
  const bare = await send("/api/mcp/token", {}, async () => Response.json({ error: "Unauthorized" }, { status: 401 }));
  assert.equal(bare.response.headers.get("www-authenticate"), `Bearer realm="Hypertask API", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`);
  const headers = { Authorization: "Bearer rejected" };
  const rejected = await send("/api/mcp/token", { headers }, async () => Response.json({ error: "Unauthorized" }, { status: 401 }));
  assert.equal(rejected.response.headers.get("www-authenticate"), `Bearer realm="Hypertask API", error="invalid_token", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`);
  const specific = await send("/api/mcp/token", {}, async () => Response.json({}, { status: 401, headers: { "WWW-Authenticate": "Bearer custom" } }));
  assert.equal(specific.response.headers.get("www-authenticate"), "Bearer custom");
});

test("the create validator refuses a NUL title on real and dry runs", async () => {
  const { validateCreateTaskBody } = loadModule("src/lib/mcp/tasks/validators.ts");
  for (const dryRun of [false, true]) {
    const { valid, response } = validateCreateTaskBody({ project_id: 15, title: "a\0b" }, null, dryRun);
    const body = await response.json();
    assert.deepEqual([valid, response.status, body.field, body.detail], [false, 400, "title", "title must not contain a NUL character"]);
  }
});

test("AI writing routes describe a bad request in one sentence", () => {
  const { requestErrorMessage } = loadModule("src/lib/mcp/requestErrorMessage.ts");
  const { requestSchema } = loadModule("src/app/api/mcp/ai/improve/schema.ts");
  const describe = (input) => requestErrorMessage(requestSchema.safeParse(input).error);
  assert.match(describe({ project_id: 15 }), /^Invalid request: text: [^{[]+$/);
  assert.match(describe({ project_id: 15, text: "x", extra: 1 }), /^Invalid request: Unrecognized key/);
  assert.equal(requestErrorMessage(new SyntaxError("Unexpected token")), "Invalid request: Request body is not valid JSON");
});

test("listing tasks never logs the caller's email", async (t) => {
  const logged = [];
  for (const level of ["log", "warn"]) t.mock.method(console, level, (...args) => logged.push(JSON.stringify(args)));
  const f = fixture();
  const { GET } = f.load("src/lib/mcp/operations/tasks/operation.ts");
  for (const query of ["project_id=15", "task_id=1&ticket_number=HTPR-1"]) await GET(new NextRequest(`${ORIGIN}/api/mcp/tasks?${query}`));
  assert.equal(logged.some((line) => line.includes(f.state.ctx.user.email)), false);
});

test("the OpenAPI document refuses writes with Allow and a request id", async () => {
  const route = loadModule("src/app/openapi.json/route.ts");
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const response = route[method](new Request(`${ORIGIN}/openapi.json`, { method }));
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET, HEAD, OPTIONS");
    assert.ok(response.headers.get("x-request-id"));
    assert.equal((await response.json()).code, "method_not_allowed");
  }
});
