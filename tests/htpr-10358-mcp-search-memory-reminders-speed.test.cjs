const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const settle = () => new Promise((r) => setImmediate(r));
const waitFor = async (check, n) => { for (let i = 0; i < 50 && check() < n; i += 1) await settle(); };
const taskRow = (id = 101) => ({ id, projectId: 15, ticketNumber: `HTPR-${id}`, uniqueIndex: id, title: "Task", description: "", section: "Todo", project: { id: 15, title: "Board" }, dueDate: null, createdAt: new Date("2026-01-01T00:00:00Z"), updatedAt: new Date("2026-01-02T00:00:00Z"), agent: null });
class MockNextResponse { static json(body, init = {}) { return Object.assign(new MockNextResponse(), { status: init.status ?? 200, body }); } }

for (const [label, parsed, query] of [
  ["legacy", { text: "", filters: {} }, "HTPR-101"],
  ["operator", { text: "HTPR-202", filters: { assignee: [{ value: "me", negated: false }] } }, "HTPR-202"],
]) {
  test(`search operation ${label} runs count and joined findMany together, then overlaps hydration`, async () => {
    const started = [], args = {}, count = deferred(), findMany = deferred(), previous = deferred(), collisions = deferred();
    const GET = load("src/lib/mcp/operations/tasks/search/operation.ts", {
      "next/server": { NextRequest: class {}, NextResponse: MockNextResponse },
      "@/lib/auth/agentScope": { recordAgentBoardScopeMiss: () => {} }, "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
      "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler, validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }), checkMcpRouteRateLimit: async () => null },
      "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) }, "@/lib/mcp/agents": { mapVisibleMcpAgent: () => undefined, mcpVisibleAgentSelect: () => ({}) },
      "@/lib/mcp/tasks/searchDescription": { searchTaskDescription: () => "" },
      "@/lib/prisma": { default: {
        project: { findMany: async () => [{ id: 15 }] },
        task: {
          count: (where) => { args.count = where; started.push("count"); return count.promise; },
          findMany: (fmArgs) => { args.findMany = fmArgs; started.push("findMany"); return findMany.promise; },
        },
      } },
      "@/utils/controllers/search/document": { turbopufferSearchTaskIds: async () => [] },
      "@/lib/mcp/tasks/resolveTask": { TICKET_KEY_PATTERN: /^HTPR-\d+$/, TaskIdentifierAmbiguityError: class extends Error {}, findTaskByIdentifier: async () => ({ id: 101, projectId: 15 }), findReusedKeyCollisions: () => { started.push("collisions"); return collisions.promise; } },
      "@/lib/mcp/tasks/previousTicketNumbers": { previousTicketNumbersFor: () => { started.push("previous"); return previous.promise; }, withPreviousTicketNumbers: (item) => item },
      "@/lib/search/operators": { MAX_SEARCH_OPERATOR_CLAUSES: 10, searchOperatorClauseCount: () => 0 }, "@/lib/search/serverOperators": { parseSearchWithChipNames: async () => parsed },
      "@/lib/search/rankedWhere": { rankedSearchWhere: async () => ({ where: {}, rankedIds: [101], commentById: new Map(), partial: false, paged: false, cursorValid: true, commentMode: false }) },
      "@/lib/mcp/listQuery": { ASSIGNED_TO_FILTER_MESSAGE: "x", hasPrWhere: () => null, normalizeTaskStatus: (value) => value, parseTaskStatusParam: () => "Normal", parseAssigneeFilter: () => ({ ok: false }), parseNumericCursor: () => null, parseSectionNot: () => [], parseUpdatedSince: () => null, projectRows: (rows) => rows, resolveListLimit: (_listQuery, limit) => limit, TASK_SEARCH_SORT_FIELDS: [], withTaskPresentation: (item) => item },
      "@/lib/mcp/readListQuery": { readListQuery: () => ({ listQuery: null }) }, "@/lib/mcp/listParams": { findIdParamOutOfRange: () => null, idOutOfRangeMessage: () => "", parseSectionFilter: () => ({}) },
    }).GET;
    const pending = GET({ nextUrl: { searchParams: new URLSearchParams({ q: query }) } });
    await waitFor(() => started.length, 2);
    assert.deepEqual([...started].sort(), ["count", "findMany"]); assert.equal(args.findMany.relationLoadStrategy, "join");
    count.resolve(1); findMany.resolve([taskRow()]);
    await waitFor(() => started.length, 4);
    assert.deepEqual([...started].slice(2).sort(), ["collisions", "previous"]);
    previous.resolve(new Map()); collisions.resolve([]);
    const res = await pending;
    assert.equal(res.status, 200); assert.equal(res.body.success, true); assert.deepEqual(res.body.tasks.map((task) => task.id), [101]);
  });
}

test("searchDocuments runs primary and fallback findMany in parallel without join", async () => {
  const started = [], calls = [], primary = deferred(), fallback = deferred();
  const row = { ...taskRow(), description_: { content: "text" }, status: "Normal", userId: 6, user: { displayName: "Person", email: "person@test" }, assignees: [], taskLabels: [] };
  const { searchDocuments } = load("src/utils/controllers/search/searchDocuments.ts", {
    "@/lib/search/operators": { MAX_SEARCH_OPERATOR_CLAUSES: 10, searchOperatorClauseCount: () => 0 },
    "@/lib/search/serverOperators": { parseSearchWithChipNames: async () => ({ text: "", filters: { board: [{ value: "15", negated: false }] } }) },
    "@/lib/search/rankedWhere": { rankedSearchWhere: async () => ({ where: { projectId: { in: [15] } }, rankedIds: [101], descriptionById: new Map(), commentById: new Map(), partial: false, commentMode: false }) },
    "@/lib/prisma": { default: {
      project: { findMany: async () => [{ id: 15 }] },
      task: { findMany: (args) => { calls.push(args); started.push(args.where.id ? "primary" : "fallback"); return args.where.id ? primary.promise : fallback.promise; } },
    } },
    "@/utils/controllers/search/document": { turbopufferGetDocuments: async () => ({ status: 200 }) },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { searchPreviewText: (text) => text },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  });
  const pending = searchDocuments(6, "assignee:me", [15], "Normal");
  await waitFor(() => started.length, 2);
  assert.deepEqual([...started].sort(), ["fallback", "primary"]); assert.ok(calls.every((call) => !Object.hasOwn(call, "relationLoadStrategy")));
  primary.resolve([row]); fallback.resolve([]);
  const result = await pending;
  assert.equal(result.status, 200);
});

test("reminders getAll slims task user select and keeps distinct without join", async () => {
  let query;
  const reminders = [{ id: 1 }];
  const handler = load("src/pages/api/reminders/getAll.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({ ownerId: 6 }) },
    "@/lib/flags": stubFlags({ "htpr-10381-reminders-trash-filter": false }),
    "@/lib/flags/definitions/htpr-10381-reminders-trash-filter": { HTPR_10381_REMINDERS_TRASH_FILTER_FLAG: "htpr-10381-reminders-trash-filter" },
    "@/lib/prisma": { default: { reminder: { findMany: async (args) => { query = args; return reminders; } } } },
  }).default;
  const result = { statusCode: 0, body: null };
  const res = { status(code) { result.statusCode = code; return res; }, json(body) { result.body = body; return res; } };
  await handler({ headers: {} }, res);
  assert.equal(result.statusCode, 200); assert.deepEqual(result.body, reminders);
  assert.deepEqual(query.include.task.include.user, { select: { id: true, displayName: true, photoURL: true, email: true } });
  assert.deepEqual(query.distinct, ["taskId"]); assert.equal(Object.hasOwn(query, "relationLoadStrategy"), false);
});
