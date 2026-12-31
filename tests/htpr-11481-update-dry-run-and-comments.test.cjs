const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loader } = require("./htpr-6927-fixtures.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");
const { setup } = require("./helpers/comment-routing.cjs");

const ORIGIN = "https://app.hypertask.ai";
const METADATA = `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`;
const user = { id: 6, email: "fixture@example.invalid", displayName: "Fixture", photoURL: null };
const tasks = [
  { id: 101, projectId: 15, sectionId: 10, status: "Normal", parentTaskId: 300 },
  { id: 102, projectId: 16, sectionId: 11, status: "Normal", parentTaskId: null },
  { id: 200, projectId: 15, sectionId: 10, status: "Normal", parentTaskId: null },
];
const sections = [
  { id: 20, projectId: 15, section_title: "Doing" },
  { id: 21, projectId: 16, section_title: "Other board" },
];
const prisma = {
  task: {
    findMany: async ({ where }) => tasks.filter(({ id }) => where.OR[0].id.in.includes(id)),
    findUnique: async ({ where }) => tasks.find(({ id }) => id === where.id) ?? null,
  },
  user: { findUnique: async () => user },
  section: {
    findUnique: async ({ where }) => sections.find(({ id }) => id === where.id) ?? null,
    findMany: async () => [],
  },
  $queryRaw: async (sql, first, second) => sql.join("?").includes("WITH RECURSIVE")
    ? []
    : tasks.filter(({ id, projectId }) => id === first && projectId === second),
};
const { executeTaskUpdate } = loader({
  "@/lib/prisma": { __esModule: true, default: prisma },
  "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  "@/lib/auth/session": { SESSION_COOKIE: "fixture_session", signSession: () => "fixture-token" },
  "@/lib/planLimits": { isPlanLimitReachedError: () => false },
  "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null },
  "@/lib/mcp/tasks/mappers": { taskDetailInclude: () => ({}), mapTaskToDetail: (task) => task },
  "@/lib/mcp/tasks/broadcastTaskUpdates": { broadcastTaskUpdates: async () => {} },
  "@/lib/mcp/tasks/agentMutationFence": { assertAgentAssignmentChangeAllowed: async () => {} },
  "@/lib/mcp/tasks/services": {},
  "@/lib/agents/activityAttribution": { actingAgentSelect: {} },
  "@/lib/pullRequests/taskPullRequests": { PullRequestLinkError: class extends Error {} },
  "@/utils/controllers/assignees/assign": {},
  "@/utils/controllers/urls/extractUrlsFromContent": {},
})("src/lib/mcp/tasks/updateTask.ts");

async function update(t, fields, dryRun) {
  const writes = [];
  t.mock.method(globalThis, "fetch", async (url) => (writes.push(String(url)), Response.json({ success: true })));
  const { response } = await executeTaskUpdate({
    request: new NextRequest(`${ORIGIN}/api/mcp/tasks/update`, { method: "POST" }),
    ctx: { user, agentId: null, teamScope: null },
    requestBody: { task_id: 101, ...fields, ...(dryRun && { dry_run: true }) },
    dryRun,
  });
  return { status: response.status, body: await response.json(), writes };
}

for (const [name, fields, status, field] of [
  ["a missing ticket", { task_id: 2147483000, title: "x" }, 404, undefined],
  ["a missing column", { sectionId: 1 }, 400, "sectionId"],
  ["a column on another board", { sectionId: 21 }, 400, "sectionId"],
  ["a missing parent", { parent_task_id: 2147483000 }, 404, "parent_task_id"],
  ["a parent on another board", { parent_task_id: 102 }, 404, "parent_task_id"],
  ["the ticket as its own parent", { parent_task_id: 101 }, 400, "parent_task_id"],
]) {
  test(`a dry run refuses ${name} exactly like the real update`, async (t) => {
    const real = await update(t, fields, false);
    const dry = await update(t, fields, true);
    assert.deepEqual([real.status, real.body.field, real.writes], [status, field, []]);
    assert.deepEqual(dry, { ...real, body: { ...real.body, valid: false } });
  });
}

test("a dry run accepts a valid column with a new or unchanged parent and writes nothing", async (t) => {
  for (const parent_task_id of [200, 300, null]) {
    const { status, body, writes } = await update(t, { sectionId: 20, parent_task_id }, true);
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body, { success: true, dry_run: true, valid: true, would: { task_ids: [101], request: { task_id: 101, sectionId: 20, parent_task_id } } });
    assert.deepEqual(writes, []);
  }
});

test("a dry run lists the tickets a mixed batch would skip", async (t) => {
  const { status, body } = await update(t, { task_id: [101, 102], sectionId: 20 }, true);
  assert.deepEqual([status, body.would.task_ids], [200, [101]]);
  assert.deepEqual(body.failed_tasks.map(({ taskId, status, field }) => [taskId, status, field]), [[102, 400, "sectionId"]]);
});

test("a comment with an unknown field is refused on real and dry runs", async () => {
  for (const dryRun of [{}, { dry_run: true }]) {
    const { post, calls } = setup();
    const { status, body } = await post({ kind: "qa", contnt_type: "html", bogus: 1, ...dryRun });
    assert.deepEqual([status, body.code, body.field, body.valid], [400, "invalid_field", "contnt_type", dryRun.dry_run ? false : undefined]);
    assert.match(body.detail, /^Unknown field "contnt_type"\. Did you mean "content_type"\? Unknown field "bogus"\. Accepted fields: .*text.*attachments\.$/);
    assert.deepEqual(calls.comments, []);
  }
});

test("a comment keeps the fields live callers send", async () => {
  const { post, calls } = setup();
  const { status, body } = await post({ kind: "qa", project_id: 15, content_type: "html", inline_images: false, has_attachments: false, images: [], mentions: [], reply_to_comment_id: 12 });
  assert.equal(status, 201, JSON.stringify(body));
  assert.equal(calls.comments.length, 1);
});

test("a rejected token and a missing one point at the same login server", async () => {
  const { createUnauthorizedResponse } = loadModule("src/lib/mcp/auth/mcpAuthErrors.ts", {
    "@/lib/prisma": { default: {} }, "@/lib/mcp/managementPermissions": {}, "@/lib/mcp/oauthTokenContract": {}, "./session": {}, "./verifyJwt": {},
  });
  const { wrapMcpRoute } = loadModule("src/lib/mcp/routeWrapper.ts", {
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
    "@/lib/api/refusal": { refusalOf: () => null },
    "@/lib/aiFeedback/automatic": { queueRestFailure: () => {} },
    "@/lib/mcp/auth": {},
    "@/lib/mcp/tasks/agentMutationLeaseAdoption": {},
    "./operationCrashReport": { reportMcpOperationCrash: () => {}, reportUnexplainedMcpServerError: () => {} },
  });
  const rejected = `Bearer realm="Hypertask API", error="invalid_token", ${METADATA}`;
  for (const [headers, challenge] of [[{ Authorization: "Bearer rejected" }, rejected], [{}, `Bearer realm="Hypertask API", ${METADATA}`]]) {
    const response = await wrapMcpRoute(async () => createUnauthorizedResponse())(new NextRequest(`${ORIGIN}/api/mcp/projects`, { headers }));
    assert.deepEqual([response.status, response.headers.get("www-authenticate")], [401, challenge]);
  }
});
