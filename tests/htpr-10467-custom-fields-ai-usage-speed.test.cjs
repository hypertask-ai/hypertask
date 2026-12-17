const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const tick = () => new Promise((resolve) => setImmediate(resolve));

function customFieldsRoute() {
  const started = [];
  let cookiesCalls = 0;
  let fieldsCalls = 0;
  const gates = { project: deferred(), fields: deferred() };
  const route = loadModule("src/app/api/customFields/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "next/headers": { cookies: async () => { cookiesCalls += 1; return { get: () => undefined }; } },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ user: { id: 7 } }) },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
    "@/lib/prisma": { default: { project: { findFirst: async () => { started.push("project"); return gates.project.promise; } } } },
    "@/utils/controllers/customFields": { getCustomFieldsForProject: () => { fieldsCalls += 1; started.push("fields"); return gates.fields.promise; } },
  });
  return {
    route, started, gates, cookiesCalls: () => cookiesCalls, fieldsCalls: () => fieldsCalls,
    request: { nextUrl: { searchParams: new URLSearchParams("projectId=15") }, headers: new Headers() },
  };
}

test("custom fields GET skips cookies and checks board access before field lookup", async () => {
  const harness = customFieldsRoute();
  const pending = harness.route.GET(harness.request);
  await tick();
  assert.equal(harness.cookiesCalls(), 0);
  assert.deepEqual(harness.started, ["project"]);
  assert.equal(harness.fieldsCalls(), 0);
  harness.gates.project.resolve({ id: 15 });
  await tick();
  assert.deepEqual(harness.started, ["project", "fields"]);
  harness.gates.fields.resolve([{ id: "field-1" }]);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, [{ id: "field-1" }]);

  const forbidden = customFieldsRoute();
  forbidden.gates.project.resolve(null);
  const denied = await forbidden.route.GET(forbidden.request);
  assert.equal(denied.status, 403);
  assert.equal(forbidden.fieldsCalls(), 0);
});

test("custom field value POST skips cookies and checks board access before field lookup", async () => {
  const started = [];
  let cookiesCalls = 0;
  let fieldCalls = 0;
  const projectGate = deferred();
  const route = loadModule("src/app/api/customFields/value/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "next/headers": { cookies: async () => { cookiesCalls += 1; return { get: () => undefined }; } },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ user: { id: 7 } }) },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7, agentId: null }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/mcp/readJsonBody": { readJsonBody: async () => ({ ok: true, body: { fieldId: "field-1", taskId: 50, value: "x" } }) },
    "@/lib/prisma": { default: {
      task: { findUnique: async () => ({ projectId: 15 }) },
      project: { findFirst: async () => { started.push("project"); return projectGate.promise; } },
    } },
    "@/utils/controllers/customFields": {
      getCustomFieldForProjectById: async () => { fieldCalls += 1; started.push("field"); return { id: "field-1" }; },
      upsertCustomFieldValue: async () => ({ id: 1, value: "x" }),
      CustomFieldValidationError: class extends Error {},
    },
  });
  const request = { headers: new Headers() };
  const pending = route.POST(request);
  await tick();
  assert.equal(cookiesCalls, 0);
  assert.deepEqual(started, ["project"]);
  assert.equal(fieldCalls, 0);
  projectGate.resolve({ id: 15 });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { id: 1, value: "x" });

  const forbiddenStarted = [];
  let forbiddenFieldCalls = 0;
  const forbiddenRoute = loadModule("src/app/api/customFields/value/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "next/headers": { cookies: async () => ({ get: () => undefined }) },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ user: { id: 7 } }) },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7, agentId: null }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/lib/mcp/readJsonBody": { readJsonBody: async () => ({ ok: true, body: { fieldId: "field-1", taskId: 50, value: "x" } }) },
    "@/lib/prisma": { default: {
      task: { findUnique: async () => ({ projectId: 15 }) },
      project: { findFirst: async () => { forbiddenStarted.push("project"); return null; } },
    } },
    "@/utils/controllers/customFields": {
      getCustomFieldForProjectById: async () => { forbiddenFieldCalls += 1; forbiddenStarted.push("field"); return { id: "field-1" }; },
      upsertCustomFieldValue: async () => ({ id: 1, value: "x" }),
      CustomFieldValidationError: class extends Error {},
    },
  });
  const denied = await forbiddenRoute.POST({ headers: new Headers() });
  assert.equal(denied.status, 403);
  assert.equal(forbiddenFieldCalls, 0);
  assert.deepEqual(forbiddenStarted, ["project"]);
});

test("team AI usage joins team reads and overlaps policy with gateway reports", async () => {
  const started = [];
  const policyGate = deferred();
  const reportResolvers = [];
  const teamCalls = [];
  const originalFetch = global.fetch;
  global.fetch = () => {
    started.push("gateway");
    return new Promise((resolve) => reportResolvers.push(() => resolve(Response.json({ results: [] }, { status: 200 }))));
  };
  try {
    const route = loadModule("src/app/api/settings/ai-usage/route.ts", {
      "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
      "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 7, accountId: null }) },
      "@/lib/prisma": { default: {
        team: { findUnique: async (args) => {
          teamCalls.push(args);
          return args.select?.members
            ? { googleAccount: { userId: 7 }, members: [] }
            : { googleAccount: { userId: 7 }, googleAccountId: null };
        } },
        aiUsage: { groupBy: async () => [] },
        project: { findMany: async () => [] },
        task: { findMany: async () => [] },
        agent: { findMany: async () => [] },
        user: { findMany: async () => [] },
      } },
      "@/utils/controllers/teams/hasTeamOwnerOrProjectAdminAccess": { default: async () => true },
      "@/app/api/ai/_lib/byokKeys": { getTeamGatewayFunding: async () => ({ source: "managed", apiKey: "key" }) },
      "@/app/api/ai/_lib/planAllowancePolicy": { resolveTeamAllowancePolicy: () => { started.push("policy"); return policyGate.promise; } },
      "@/app/api/ai/_lib/planGate": { storePlanIdForProject: async () => "Pro" },
      "@/app/api/ai/_lib/sharedAllowance": { billedCostEnabled: async () => false, teamAllowanceSnapshot: async () => undefined },
      "@/lib/aiAllowancePolicy": { teamAiAllowanceUsd: () => 5 },
      "./gatewayUsage": {
        gatewayBillingPeriodRange: () => ({ startDate: "2026-12-01", endDate: "2026-12-31" }),
        aggregateGatewayTeamUsage: () => ({ totalCost: 0 }),
        aggregateGatewaySystemSpend: () => 0,
        buildDisplayModelUsage: () => [],
        aggregateGatewayByModel: () => [],
        buildGatewayMemberSpendRows: () => [],
      },
    });
    const pending = route.GET({ url: "https://example.test/api/settings/ai-usage?teamId=team" });
    await tick();
    await tick();
    assert.ok(started.includes("policy"));
    assert.equal(started.filter((entry) => entry === "gateway").length, 3);
    assert.ok(teamCalls.every((args) => args.relationLoadStrategy === "join"));
    policyGate.resolve({ mode: "legacy" });
    for (const resolve of reportResolvers) resolve();
    const response = await pending;
    assert.equal(response.status, 200);
    assert.equal(response.body.fundingSource, "managed");
  } finally {
    global.fetch = originalFetch;
  }
});
