const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const registry = loadModule("src/lib/mcp/registry/user.ts", {}, options);
const validation = (name) => loadModule(`src/lib/mcp-server/validations/${name}.validation.ts`, {}, options);

const human = { user: { id: 6, email: "owner@example.test", displayName: null }, agentId: null, teamScope: null };

function load(name, prisma, ctx = human) {
  return loadModule(`src/lib/mcp/operations/user/${name}/operation.ts`, {
    "@/hooks/useResendVerificationEmail": {},
    "@/lib/api/refusal": { refusalOf: () => null, refusalResponse: () => null },
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => new Response(null, { status: 401 }) },
    "@/lib/mcp/managementKeyTeamScope": { agentWithinTeamWhere: () => ({}) },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash() {} },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ctx },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { getProjectListingWhere: () => ({}) },
  });
}

async function patchProfile(body, ctx) {
  const writes = [];
  const prisma = {
    user: {
      findUnique: async () => ({ displayName: "Old", photoURL: null }),
      update: async ({ data }) => (writes.push(data), { id: 6, displayName: "Old", photoURL: null, ...data }),
    },
    userPicture: { upsert: async () => ({}) },
    $transaction: async (run) => run(prisma),
  };
  const request = new NextRequest("http://localhost/api/mcp/user/profile", { method: "PATCH", body });
  const response = await load("profile", prisma, ctx).PATCH(request);
  return { status: response.status, body: await response.json(), writes };
}

test("MCP tools read their user, help docs and RAG schemas from the registry", () => {
  const user = validation("user");
  assert.equal(user.getUpdateProfileBaseSchema(), registry.userProfileUpdateOperation.requestFields);
  assert.equal(user.getUpdateProfileInputSchema(), registry.userProfileUpdateOperation.request);
  assert.equal(user.UpdateProfileInputSchema, registry.userProfileUpdateOperation.request);
  assert.equal(validation("help-docs").getSearchHelpDocsBaseSchema(), registry.helpDocsSearchOperation.request);
  assert.equal(validation("rag-retrieval").getRagRetrievalBaseSchema(), registry.ragRetrievalOperation.request);
});

test("GET user context answers 200 with exactly the registry response", async () => {
  const project = { id: 15, title: "Board", description: null, name: "board", ownerId: 6, owner: null, status: "Normal", sections: [], section: [], labels: [], createdAt: new Date("2026-01-01"), _count: { members: 1, tasks: 2 } };
  const agent = { id: "agent-1", displayName: "Agent" };
  const { GET } = load("context", {
    user: { findUnique: async () => ({ accountId: "acct" }) },
    team: { findMany: async () => [{ id: "team-1", title: null }] },
    member_Team: { findMany: async () => [{ team: { id: "team-2", title: "Two" } }] },
    project: { findMany: async () => [project] },
    agent: { findFirst: async () => agent, findMany: async () => [agent] },
  }, { ...human, agentId: "agent-1" });
  const response = await GET(new NextRequest("http://localhost/api/mcp/user/context"));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(body), ["success", "user", "connected_agent", "teams", "projects", "all_agents"]);
  assert.deepEqual(registry.userContextOperation.response.parse(body), body);
  assert.deepEqual(body.connected_agent, agent);
});

test("PATCH profile keeps accepting legacy bodies", async () => {
  const result = await patchProfile(JSON.stringify({ displayName: " Ada ", photoURL: "", client: "old" }));
  assert.equal(result.status, 200);
  assert.deepEqual(result.writes, [{ displayName: "Ada" }]);
  assert.deepEqual(result.body, { success: true, user: { id: 6, email: "owner@example.test", displayName: "Ada", photoURL: null } });
  assert.deepEqual(registry.userProfileUpdateOperation.response.parse(result.body), result.body);
});

test("PATCH profile keeps every legacy error status, message and code", async () => {
  const required = "At least one of displayName or photoURL must be provided";
  for (const [input, message, field, code] of [
    ["{", "Invalid request body", "body", "invalid_json"],
    ["[]", "Request body must be a JSON object", "body", "invalid_type"],
    ["null", "Request body must be a JSON object", "body", "invalid_type"],
    ["{}", required, "body", "no_fields_provided"],
    ['{"client":"old"}', required, "body", "no_fields_provided"],
    ['{"displayName":""}', required, "body", "no_fields_provided"],
    ['{"displayName":null,"photoURL":1}', "displayName must be a string", "displayName", "invalid_type"],
    ['{"photoURL":1}', "photoURL must be a string", "photoURL", "invalid_type"],
    ['{"displayName":"  "}', "displayName must be a non-empty string", "displayName", "invalid_value"],
    ['{"displayName":"<x>"}', "displayName must not contain < or > characters", "displayName", "invalid_value"],
    [JSON.stringify({ displayName: "a".repeat(101) }), "displayName must not exceed 100 characters", "displayName", "max_length_exceeded"],
    ['{"photoURL":"ftp://a.test/x"}', "photoURL must be a valid http(s) URL", "photoURL", "invalid_url"],
  ]) {
    const { status, body, writes } = await patchProfile(input);
    assert.deepEqual({ status, body, writes }, { status: 400, body: { success: false, error: "Validation error", message, details: { field, code } }, writes: [] }, input);
  }
  const agent = await patchProfile('{"displayName":"Ada"}', { ...human, agentId: "agent-1" });
  assert.deepEqual([agent.status, agent.body.details.code], [403, "agent_forbidden"]);
});
