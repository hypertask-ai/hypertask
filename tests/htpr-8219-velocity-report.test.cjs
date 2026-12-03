const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");

const REPORT = { projectId: 15, range: "30d", points: [{ day: "2026-10-29", done: 3 }] };

function request(query = "") {
  return { nextUrl: { searchParams: new URLSearchParams(query) } };
}

function world({ authed = true, report = REPORT, args = [] } = {}) {
  const { GET } = load("src/lib/mcp/operations/reports/velocity/operation.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/lib/mcp/auth": {
      validateMcpAuth: async () => (authed ? { user: { id: 6 }, agentId: null, teamScope: null } : null),
      checkMcpRateLimit: async () => null,
    },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/flags": { isFeatureEnabled: async () => true },
    "@/utils/controllers/reports/velocityReport": {
      loadVelocityReport: async (input) => {
        args.push(input);
        return report;
      },
    },
  });
  return { GET, args };
}

test("the agent door returns the board numbers", async () => {
  const { GET, args } = world();
  const response = await GET(request("project_id=15&range=30d"));
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { success: true, report: REPORT });
  assert.deepEqual(args, [{
    projectId: 15,
    userId: 6,
    actingUserId: 6,
    actingAgentId: null,
    teamScope: null,
    rangeKey: "30d",
  }]);
});

test("an unsigned request is refused", async () => {
  const { GET } = world({ authed: false });
  const response = await GET(request("project_id=15"));
  assert.equal(response.status, 401);
});

test("a missing project_id is a field error, not a crash", async () => {
  const { GET, args } = world();
  const response = await GET(request(""));
  assert.equal(response.status, 400);
  assert.equal(args.length, 0);
});

test("a board the caller cannot see is refused as not found", async () => {
  const { GET } = world({ report: null });
  const response = await GET(request("project_id=99"));
  assert.equal(response.status, 404);
});
