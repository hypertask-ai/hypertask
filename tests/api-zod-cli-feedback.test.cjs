const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const next = { NextResponse: { json: (body, init) => Response.json(body, init) } };
const request = (body, malformed = false) => ({
  headers: new Headers(),
  json: async () => {
    if (malformed) throw new SyntaxError("Invalid JSON");
    return body;
  },
});
async function expectResponse(handler, body, status, payload, malformed = false) {
  const response = await handler(request(body, malformed));
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), payload);
  return response;
}

function tokenRoute({ limited = false, payload = false } = {}) {
  const consumed = [];
  const redis = {
    incr: async () => limited ? 31 : 1,
    expire: async () => {},
    eval: async (...args) => { consumed.push(args[2]); return payload; },
  };
  const { POST } = loadModule("src/app/api/cli/token-exchange/route.ts", {
    "next/server": next,
    "@/lib/redis": { getRedis: async () => redis },
    "@/lib/mcp/auth": { createMcpToken: (...args) => { assert.deepEqual(args, [7, "a@example.com", "30d"]); return "token"; } },
    "@/lib/prisma": { default: {} },
    "@prisma/client": { LogType: { Signup: "Signup" }, Status: { Normal: "Normal" } },
    "@/utils/controllers/logs/createLog": { default: async () => {} },
    "@/lib/telemetry/analyticsIntents": { enqueueOutsideSaveAndProcessSoon: async (fn) => fn() },
    "@/lib/telemetry/activationOccurrences": { enqueueAgentConnection: async () => {} },
  });
  return { POST, consumed };
}

test("token exchange preserves rate limiting, missing codes, malformed JSON and consumed codes", async () => {
  const limited = tokenRoute({ limited: true });
  const response = await expectResponse(limited.POST, null, 429, { error: "Too many requests. Please try again in a moment." }, true);
  assert.equal(response.headers.get("Retry-After"), "60");
  assert.deepEqual(limited.consumed, []);
  const { POST, consumed } = tokenRoute();
  for (const body of [{}, { code: "" }, { code: false }, { code: 0 }]) {
    await expectResponse(POST, body, 400, { error: "Code is required" });
  }
  assert.deepEqual(consumed, []);
  await expectResponse(POST, null, 500, { error: "Internal server error" });
  await expectResponse(POST, {}, 500, { error: "Internal server error" }, true);
  await expectResponse(POST, { code: "expired" }, 401, { error: "Invalid or expired code" });
  assert.deepEqual(consumed, ["cli_auth:expired"]);
  for (const code of [1, true, [], {}]) {
    await expectResponse(POST, { code }, 401, { error: "Invalid or expired code" });
  }
  assert.deepEqual(consumed, ["cli_auth:expired", "cli_auth:1", "cli_auth:true", "cli_auth:", "cli_auth:[object Object]"]);
});

test("token exchange retains successful payload handling and stored-payload errors", async () => {
  await expectResponse(tokenRoute({ payload: '{"userId":7,"email":"a@example.com"}' }).POST, { code: " abc ", extra: true }, 200, { token: "token" });
  await expectResponse(tokenRoute({ payload: '{}' }).POST, { code: "abc" }, 500, { error: "Invalid payload in code" });
});

function agentRoute({ authenticated = true, cookie = false, authCode = {}, agent = { id: "agent-1" } } = {}) {
  const updates = [];
  const lookups = [];
  const { POST } = loadModule("src/app/api/oauth/authorization-code/agent/route.ts", {
    "next/server": next,
    "next/headers": { cookies: async () => ({ get: () => cookie ? { value: '{"id":7}' } : undefined }) },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => authenticated ? { user: { id: 7 } } : null },
    "@/lib/prisma": { default: {
      oAuthAuthorizationCode: {
        findUnique: async () => authCode === null ? null : { used: false, expires_at: new Date(Date.now() + 60000), user_id: 7, ...authCode },
        update: async (args) => updates.push(args),
      },
      agent: { findFirst: async (args) => { lookups.push(args); return agent; } },
    } },
  });
  return { POST, updates, lookups };
}

test("agent binding authenticates before parsing and retains code error responses", async () => {
  await expectResponse(agentRoute({ authenticated: false }).POST, {}, 401, { success: false, error: "Unauthorized" }, true);
  const { POST, updates } = agentRoute();
  for (const body of [null, [], "abc", {}, { code: 1 }, { code: "" }]) {
    await expectResponse(POST, body, 400, { success: false, error: "code is required" });
  }
  await expectResponse(POST, {}, 500, { success: false, error: "Internal server error" }, true);
  for (const [authCode, status, error] of [
    [null, 404, "Authorization code does not exist"],
    [{ used: true }, 400, "Authorization code has already been used"],
    [{ expires_at: new Date(0) }, 400, "Authorization code has expired"],
    [{ user_id: 8 }, 403, "Forbidden"],
  ]) await expectResponse(agentRoute({ authCode }).POST, { code: "abc", agentId: "agent-1" }, status, { success: false, error });
  assert.deepEqual(updates, []);
  await expectResponse(POST, { code: "abc", agentId: 123 }, 500, { success: false, error: "Internal server error" });
  await expectResponse(agentRoute({ authCode: null }).POST, { code: "abc", agentId: 123 }, 404, { success: false, error: "Authorization code does not exist" });
});

test("agent binding supports cookie auth, clearing and owned-agent lookup", async () => {
  for (const agentId of [undefined, null, ""]) {
    const { POST, updates, lookups } = agentRoute({ authenticated: false, cookie: true });
    await expectResponse(POST, { code: "abc", agentId }, 200, { success: true, agentId: null });
    assert.deepEqual(updates, [{ where: { code: "abc" }, data: { agent_id: null } }]);
    assert.deepEqual(lookups, []);
  }
  const { POST, updates, lookups } = agentRoute();
  await expectResponse(POST, { code: "abc", agentId: "agent-1" }, 200, { success: true, agentId: "agent-1" });
  assert.deepEqual(lookups, [{ where: { id: "agent-1", userId: 7, revokedAt: null }, select: { id: true } }]);
  assert.deepEqual(updates, [{ where: { code: "abc" }, data: { agent_id: "agent-1" } }]);
  await expectResponse(agentRoute({ agent: null }).POST, { code: "abc", agentId: "revoked" }, 400, { success: false, error: "Invalid or revoked agent" });
});

function feedbackRoute(authenticated = true) {
  const tasks = [];
  const { POST } = loadModule("src/app/api/feedback/route.ts", {
    "next/server": next,
    "@/lib/identity": { userIdSchema: { parse: (id) => id } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => authenticated ? { userId: 7 } : null },
    "@/lib/prisma": { default: {
      user: { findUnique: async () => ({ id: 7, displayName: "Alice", email: "a@example.com" }) },
      project: { findFirst: async () => ({ uniqueIdentifier: "HTPR", ownerId: 8, section: [{ id: 4389, section_title: "Feedback" }] }) },
      label: { findFirst: async () => ({ id: 9 }) },
      member: { findMany: async () => [] },
    } },
    "@/lib/realtime/server": { broadcastInboxChange: () => {} },
    "@/utils/htmlEscape": { escapeHtml: (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;") },
    "@/utils/controllers/assignees/assign": { default: async () => ({ status: 200 }) },
    "@/utils/controllers/tasks/createTaskCore": { createProvisionedTaskCore: async (args) => { tasks.push(args); return { task: { id: 42 } }; } },
    "@/lib/storage/hypertasksS3": { HYPERTASKS_STORAGE_PUBLIC_BASE_URL: "https://storage.example.com" },
    "@/lib/flags": { isFeatureEnabled: async () => false },
    "@/lib/flags/keys": { HTPR_8887_FEEDBACK_BRAIN_TAG_FLAG: "brain" },
  });
  return { POST, tasks };
}

test("feedback preserves validation precedence, limits, defaults and screenshot rejection", async () => {
  await expectResponse(feedbackRoute(false).POST, {}, 401, { success: false, error: "Unauthorized" }, true);
  const { POST, tasks } = feedbackRoute();
  for (const [body, error] of [
    [{ notify: null }, "Notify must be a boolean"],
    [null, "Feedback must be between 1 and 5000 characters"],
    [{ text: 123 }, "Feedback must be between 1 and 5000 characters"],
    [{ text: "x".repeat(5001) }, "Feedback must be between 1 and 5000 characters"],
    [{ text: "<p> </p>" }, "Feedback must be between 1 and 20000 characters"],
    [{ text: "<p>" + "x".repeat(20000) }, "Feedback must be between 1 and 20000 characters"],
    ...["pathname", "pageTitle", "userAgent", "appVersion", "screenshotUrl"].flatMap((field) => [null, 1, "x".repeat(301)].map((value) => [{ text: "ok", [field]: value, kind: "invalid" }, "Feedback context fields must be strings up to 300 characters"])),
    [{ text: "ok", kind: "invalid" }, "Invalid feedback kind"],
    [{ text: "ok", screenshotUrl: "https://other.example.com/a.png" }, "Invalid screenshot URL"],
  ]) await expectResponse(POST, body, 400, { success: false, error });
  await expectResponse(POST, {}, 400, { success: false, error: "Feedback must be between 1 and 5000 characters" }, true);
  assert.deepEqual(tasks, []);
  await expectResponse(POST, { text: "  Hello & world  ", kind: null, pathname: " /project ", extra: true }, 200, { success: true });
  assert.equal(tasks[0].title, "Bug: Hello & world");
  assert.ok(tasks[0].description.includes("<p>Hello &amp; world</p>"));
  assert.ok(tasks[0].description.includes("/project</li>"));
  assert.ok(tasks[0].description.includes("<strong>Notify:</strong> yes"));
  for (const kind of ["Bug", "Idea", "Question", "Praise"]) {
    await expectResponse(POST, { text: "<p>Hello</p><script>bad()</script>", kind, notify: false }, 200, { success: true });
    assert.equal(tasks.at(-1).title, `${kind}: Hello bad()`);
    assert.ok(!tasks.at(-1).description.includes("<script>"));
    assert.ok(!tasks.at(-1).description.includes("<strong>Notify:</strong>"));
  }
});
