const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { load } = require("./task-route-loader.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const spec = require("../src/generated/openapi.json");

const ORIGIN = "https://app.hypertask.ai";
const ctx = { user: { id: 6, email: "fixture@example.invalid" }, agentId: null, teamScope: null };
const RANGES = ["1d", "7d", "14d", "30d", "3m", "6m", "12m"];

function harness(route) {
  const calls = [];
  const record = (result) => async (input) => (calls.push(input), result);
  const handlers = load(`src/app/api/mcp/${route}/route.ts`, {
    "@/lib/prisma": { default: {} },
    "@/lib/flags": stubFlags({}),
    "@/lib/realtime/server": {},
    "@/lib/errors/reportError": {},
    "@/app/api/ai/_lib/aiErrorReport": {},
    "@/app/api/ai/_lib/byokKeys": {},
    "@/app/api/settings/ai-usage/gatewayUsage": {},
    "@/lib/mcp/managementPermissions": {},
    "@/lib/auth/sessionUserRecord": {},
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash() {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ctx,
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }), withMcpRouteMutationLease: (_db, _actor, run) => run(),
    },
    "@/lib/mcp/auth": { checkMcpRateLimit: async () => null, validateMcpAuth: async () => ctx, extractBearerToken: () => null, isManagementKeyToken: () => false },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: (_write, run) => run() },
    "@/lib/mcp/idempotency/idempotencyStore": { IdempotencyAccessError: class extends Error {}, IdempotencyInProgressError: class extends Error {} },
    "@/lib/mcp/featureCatalog": {},
    "@/lib/mcp/tasks/agentMutationFence": { TaskTeamScopeError: class extends Error {} },
    "@/lib/mcp/tasks/mappers": {},
    "@/lib/mcp/tasks/previousTicketNumbers": {},
    "@/lib/mcp/tasks/resolveTask": { findTaskByIdentifier: record(null), findTaskByStringIdentifier: record(null), taskIdentifierErrorResponse: () => null, validateTaskIdentifier: () => ({ valid: true }) },
    "@/lib/mcp/tasks/services": {},
    "@/lib/mcp/tasks/myTasksSummary": { getMyTasksSummary: record({ success: true }), MY_TASKS_DEFAULT_LIMIT: 50, MY_TASKS_MAX_LIMIT: 100 },
    "@/lib/mcp/tasks/updateTask": { executeTaskUpdate: async ({ requestBody }) => (calls.push(requestBody), { outcome: "updated", response: Response.json({ success: true, task: { id: 1 } }) }) },
    "@/lib/mcp/views/services": {},
    "@/lib/tasks/taskTracking": { setTaskTracking: record({ status: 200, body: {} }) },
    "@/lib/tasks/setWaitingOn": { setTaskWaitingOn: record({ status: 200, body: {} }) },
    "@/lib/taskCardActions/writeLocks": {},
    "@/lib/timeTracking": { logMinutes: record({}), TimeTrackingDisabledError: class extends Error {} },
    "@/utils/controllers/customFields": { CustomFieldValidationError: class extends Error {} },
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [] },
    "@/utils/controllers/notifications/boardAccess": { notificationBoardAccessWhere: () => ({}) },
    "@/utils/controllers/pages/pageService": {},
    "@/utils/controllers/pages/standaloneContent": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/controllers/reminders/inboxReminderJobs": {},
    "@/utils/controllers/reminders/revision": {},
    "@/utils/controllers/reports/velocityReport": { loadVelocityReport: record({ points: [] }) },
    "@/utils/controllers/tasks/myTasksSnooze": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {},
  });
  const send = async (method, query, body) => {
    const response = await handlers[method](new NextRequest(`${ORIGIN}/api/mcp/${route}${query}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
    return { status: response.status, body: typeof response.json === "function" ? await response.json() : response.body };
  };
  return { calls, get: (query) => send("GET", `?${query}`), post: (body) => send("POST", "", body) };
}

const BODIES = {
  "tasks/batch": { op: "get", task_ids: [1], ticket_numbers: ["X-1"], identifiers: [], project_id: 15, updates: [] },
  "time/log": { task: "42", minutes: 30, date: "2026-12-01", note: "x", timezone_offset_minutes: 0 },
  "inbox/archive": { notification_ids: [1], remind_at: "2027-06-01T00:00:00Z" },
  "inbox/unarchive": { notification_ids: [1] },
  "inbox/seen": { notification_ids: [1] },
  "pages/create": { task_id: 1, ticket_number: "X-1", unique_index: 1, project_id: 15, title: "x", content: "x", content_type: "html", parent_page_id: 2 },
  "tasks/follow": { action: "follow", taskId: 1, remindAt: null },
  "tasks/waiting-on": { taskId: 1, userId: 2, agentId: null, blockerCommentId: null, reason: "x" },
  "tasks/session": { task_id: 1, ticket_number: "X-1", project_id: 15, session_id: "s-1", status: "Active", resume_command: "x" },
  "custom-fields/value": { task_id: 1, field_id: "f", field_name: "ICE", value: 1 },
};
const LEASE = { task_id: 1, ttl_seconds: 60, lease_token: "x", require_assignment: true, require_unassigned: false, require_no_agent_assignment: false };

async function assertUnknownFieldsRefused(route, accepted) {
  for (const [field, value] of [["dry_run", true], ["bogus", 1]]) {
    const { calls, post } = harness(route);
    const { status, body } = await post({ ...accepted, [field]: value });
    assert.deepEqual([status, body.code, body.field, calls], [400, "invalid_field", field, []], JSON.stringify(body));
    const [, listed] = /^Unknown field "\w+"\..* Accepted fields: (.+)\.$/.exec(body.detail);
    assert.deepEqual(listed.split(", ").sort(), Object.keys(accepted).sort());
  }
}

for (const [route, accepted] of Object.entries(BODIES)) {
  test(`${route} refuses dry_run and unknown fields before any lookup and names every accepted field`, () => assertUnknownFieldsRefused(route, accepted));
}

test("tasks/lease/claim refuses dry_run and unknown fields before any lookup", async () => {
  ctx.agentId = "agent-1";
  try {
    await assertUnknownFieldsRefused("tasks/lease/claim", LEASE);
  } finally {
    ctx.agentId = null;
  }
});

test("batch updates take section_id and refuse unknown fields inside an item", async () => {
  const { calls, post } = harness("tasks/batch");
  const { status, body } = await post({ op: "update", updates: [{ task_id: 1, section_id: 4309 }, { task_id: 2, titel: "x" }] });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(calls, [{ task_id: 1, sectionId: 4309 }]);
  assert.deepEqual(body.results.map(({ success, code, field }) => [success, code, field]), [[true, undefined, undefined], [false, "invalid_field", "titel"]]);
  const lookup = await post({ op: "get", identifiers: [{ ticket_numbr: "X-1" }] });
  assert.deepEqual([lookup.status, lookup.body.field], [400, "ticket_numbr"]);
});

test("a JSON filter refuses unknown keys and wrong value types and keeps every valid one", async () => {
  const { readListQuery } = loadModule("src/lib/mcp/readListQuery.ts");
  const read = (filter) => readListQuery(new URLSearchParams({ filter: JSON.stringify(filter) }));
  for (const [filter, message] of [
    [{ sectoin: "QA" }, /^Unknown filter key "sectoin"\. Use one of: section, section_not, label, /],
    [{ section: 5 }, /^filter\.section must be a string$/],
    [{ status: true }, /^filter\.status must be a string$/],
    [{ label: [5] }, /^filter\.label must be a string or a list of strings$/],
    [{ assignee: { id: 6 } }, /^filter\.assignee must be a string or a number$/],
    [{ has_pr: 1 }, /^filter\.has_pr must be a string or a boolean$/],
  ]) {
    const { error } = read(filter);
    assert.equal(error?.status, 400, JSON.stringify(filter));
    assert.match((await error.json()).message, message);
  }
  const valid = { section: "QA", section_not: ["Done"], label: ["a", "b"], assignee: 6, status: "open", updated_since: "2026-02-28", has_pr: true };
  assert.deepEqual(read(valid).listQuery.filter, { ...valid, status: "Normal", has_pr: "true" });
  assert.deepEqual(read({ section: null, label: "" }).listQuery.filter, {});
});

test("boolean query params take only true or false", async () => {
  for (const [route, field] of [["tasks/mine", "overdue_only"], ["tasks/mine", "include_tasks"], ["view", "include_settings"]]) {
    for (const value of ["1", "yes", "maybe"]) {
      const { calls, get } = harness(route);
      const { status, body } = await get(`${field}=${value}`);
      assert.deepEqual([status, body.code, body.field, body.allowed_values, calls], [400, "invalid_field", field, [true, false], []], `${field}=${value}`);
    }
  }
  const { calls, get } = harness("tasks/mine");
  for (const query of ["", "overdue_only=true&include_tasks=false", "overdue_only=false&include_tasks=true"]) assert.equal((await get(query)).status, 200, query);
  assert.deepEqual(calls.map(({ overdueOnly, includeTasks }) => [overdueOnly, includeTasks]), [[false, true], [true, false], [false, true]]);
});

test("velocity reports refuse an unknown range over REST and MCP", async () => {
  const { calls, get } = harness("reports/velocity");
  const { status, body } = await get("project_id=15&range=bogus");
  assert.deepEqual([status, body.code, body.field, body.allowed_values, calls], [400, "invalid_field", "range", RANGES, []]);
  for (const query of ["range=7d", "range=", ""]) assert.equal((await get(`project_id=15&${query}`)).status, 200, query);
  assert.deepEqual(calls.map(({ rangeKey }) => rangeKey), ["7d", null, null]);

  const { reportsRequestSchema } = loadModule("src/lib/mcp/registry/reports.ts");
  const accepts = (range) => reportsRequestSchema.safeParse({ action: "velocity", project_id: 15, range }).success;
  assert.deepEqual([accepts("bogus"), accepts(undefined), ...RANGES.map(accepts)], [false, true, ...RANGES.map(() => true)]);
  const documented = spec.paths["/api/mcp/reports/velocity"].get.parameters.find(({ name }) => name === "range");
  assert.deepEqual(documented.schema, { type: "string", enum: RANGES });
});

test("usage and analytics refuse a since date that does not exist", async () => {
  for (const route of ["agents/analytics", "ai/usage"]) {
    const { status, body } = await harness(route).get("project_id=15&since=2026-02-31");
    assert.deepEqual([status, body.field], [400, "since"], route);
  }
});

test("MCP replies are never cached", async () => {
  const { handleStatelessMcpRequest } = loadModule("src/lib/mcp-server/stateless-http.ts", {
    "server-only": {},
    "@/lib/prisma": { default: {} },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/lib/flags": stubFlags({ "htpr-9816-mcp-code-mode": true }),
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash() {} },
  });
  for (const accept of ["application/json", "text/event-stream"]) {
    const response = await handleStatelessMcpRequest(
      new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { Accept: accept }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) }),
      { token: "fixture", clientId: "6" }, [],
    );
    assert.equal(response.headers.get("Cache-Control"), "private, no-store", accept);
  }
});
