const assert = require("node:assert/strict");
const test = require("node:test");
const { NextResponse } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const down = new Error("lookup down");

function gatedCalls(names) {
  const started = [];
  const gates = Object.fromEntries(names.map((name) => [name, Promise.withResolvers()]));
  const call = (name) => {
    started.push(name);
    return gates[name].promise;
  };
  return { started, gates, call };
}

function pages(t, { signedIn = true } = {}) {
  t.mock.method(console, "error", () => {});
  const calls = gatedCalls(["limit", "body", "standalone"]);
  const buckets = [];
  const reads = [];
  const updates = [];
  const route = loadModule("src/app/api/pages/[publicId]/route.ts", {
    "next/headers": { cookies: async () => ({ get: () => ({ value: "synthetic" }) }) },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: true, user: { id: 8 } }) },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => (signedIn ? { userId: 7 } : null) },
    "@/lib/api/rateLimit": {
      checkRestRateLimit: (userId, bucket) => {
        buckets.push([userId, bucket]);
        return calls.call("limit");
      },
    },
    "@/utils/controllers/pages/standalonePagesEnabled": { standalonePagesEnabled: () => calls.call("standalone") },
    "@/utils/controllers/pages/standaloneContent": { storedPageContentType: async ({ contentType }) => contentType },
    "@/utils/controllers/pages/pageService": {
      PageArchivedError: class extends Error {},
      PageConflictError: class extends Error {},
      getPage: async (options) => {
        reads.push(options);
        return { id: 1, publicId: options.publicId, version: 2 };
      },
      updatePage: async (options) => {
        updates.push(options);
        return { id: 1, publicId: "page-1", version: 3 };
      },
    },
  });
  const request = { headers: new Headers(), json: () => calls.call("body") };
  const send = (method) => route[method](request, { params: Promise.resolve({ publicId: "page-1" }) });
  return { ...calls, buckets, reads, updates, send };
}

for (const [method, bucket, expected] of [
  ["GET", "read", ["limit", "standalone"]],
  ["PATCH", "write", ["limit", "body", "standalone"]],
]) {
  test(`${method} page starts its checks together and reads the page only after the rate limit passes`, async (t) => {
    const { send, started, gates, buckets, reads, updates } = pages(t);
    const pending = send(method);
    await tick();
    assert.deepEqual(started, expected);
    assert.deepEqual(buckets, [[7, bucket]]);
    gates.body.resolve({ title: "New" });
    gates.standalone.resolve(false);
    await tick();
    assert.deepEqual(reads, []);
    gates.limit.resolve(null);
    assert.equal((await pending).status, 200);
    assert.deepEqual(reads, [{ publicId: "page-1", userId: 7, standalonePagesEnabled: false }]);
    assert.deepEqual(updates.map(({ title }) => title), method === "PATCH" ? ["New"] : []);
  });

  test(`${method} page rate limit wins over every other failure`, async (t) => {
    const { send, gates, reads, updates } = pages(t);
    const pending = send(method);
    await tick();
    if (method === "PATCH") gates.body.reject(down);
    gates.standalone.reject(down);
    await tick();
    gates.limit.resolve(NextResponse.json({ error: "Too many requests" }, { status: 429 }));
    assert.equal((await pending).status, 429);
    assert.deepEqual([reads, updates], [[], []]);
  });

  test(`${method} page keeps the 500 when a check fails`, async (t) => {
    for (const failing of ["limit", "standalone"]) {
      const { send, gates, reads } = pages(t);
      const pending = send(method);
      await tick();
      gates[failing].reject(down);
      gates.limit.resolve(null);
      gates.body.resolve({ title: "New" });
      gates.standalone.resolve(true);
      assert.equal((await pending).status, 500);
      assert.deepEqual(reads, []);
    }
  });
}

test("PATCH page body refusals beat a standalone lookup failure", async (t) => {
  for (const [settle, error] of [
    [(gate) => gate.reject(down), "Request body must be valid JSON"],
    [(gate) => gate.resolve([]), "Request body must be a JSON object"],
    [(gate) => gate.resolve({}), "title or content must be provided"],
  ]) {
    const { send, gates, reads } = pages(t);
    const pending = send("PATCH");
    await tick();
    gates.limit.resolve(null);
    gates.standalone.reject(down);
    settle(gates.body);
    const response = await pending;
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error });
    assert.deepEqual(reads, []);
  }
});

test("GET page with only a cookie session skips the rate limit", async (t) => {
  const { send, started, gates, reads } = pages(t, { signedIn: false });
  gates.standalone.resolve(true);
  assert.equal((await send("GET")).status, 200);
  assert.deepEqual(started, ["standalone"]);
  assert.equal(reads[0].userId, 8);
});

function modelStatus() {
  const calls = gatedCalls(["canary", "team", "account", "viewer"]);
  const funded = [];
  const viewers = [];
  const { GET } = loadModule("src/app/api/mcp/ai/models/status/route.ts", {
    "@/app/api/ai/_lib/byokKeys": { getTeamGatewayFunding: async ({ trustedTeamId }) => { funded.push(trustedTeamId); return { source: "shared" }; } },
    "@/app/api/ai/_lib/aiErrorReport": { reportAiRequestError: async () => {} },
    "@/lib/ai/forcedTeamKey": { isOwnKeyOnlySettings: () => false },
    "@/lib/ai/jevDuplicateHint": { DUPLICATE_DECISION_MODEL_SLUG: "jev" },
    "@/lib/ai/modelCanary": { readModelCanaryStatus: () => calls.call("canary") },
    "@/lib/aiProviders": { isGdprSafeModeEnabled: () => false },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (run) => run, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ({ user: { id: 7 }, agentId: null, teamScope: null }) },
    "@/lib/prisma": { default: { team: { findMany: () => calls.call("team") }, user: { findUnique: () => calls.call("account") } } },
    "@/utils/controllers/teams/aiProviderSettingsView": { providerRows: () => [] },
    "@/utils/controllers/teams/getTeamAiSettingsForViewer": { getTeamAiSettingsForViewer: (...args) => { viewers.push(args); return calls.call("viewer"); } },
  });
  return { ...calls, funded, viewers, send: () => GET({ nextUrl: new URL("http://mcp.test/api/mcp/ai/models/status") }) };
}

for (const allowed of [true, false]) {
  test(`model status overlaps its reads and ${allowed ? "funds only after" : "never funds without"} viewer access`, async () => {
    const { send, started, gates, funded, viewers } = modelStatus();
    const pending = send();
    await tick();
    assert.deepEqual(started, ["canary", "team", "account"]);
    gates.account.resolve({ accountId: "acct-1" });
    gates.team.resolve([{ id: "team-1" }]);
    await tick();
    assert.deepEqual([viewers, funded], [[[7, "acct-1", "team-1"]], []]);
    gates.viewer.resolve(allowed ? { ok: true, settings: {} } : { ok: false });
    gates.canary.resolve({ state: "enabled" });
    const response = await pending;
    const { state, settings } = await response.json();
    assert.deepEqual([response.status, response.headers.get("cache-control"), state], [200, "private, no-store", "enabled"]);
    assert.equal(settings.teamId, allowed ? "team-1" : null);
    assert.deepEqual(funded, allowed ? ["team-1"] : []);
  });
}
