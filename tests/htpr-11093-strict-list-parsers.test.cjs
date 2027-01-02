const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { loadRoute: loadComments } = require("./helpers/comment-list-route.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const TOO_LARGE = "ids go up to 2147483647";
const LIMIT = "limit must be a positive integer";
const routeStubs = {
  "@/lib/mcp/routeWrapper": {
    wrapMcpRoute: (handler) => handler,
    checkMcpRouteRateLimit: async () => null,
    validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
  },
  "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
  "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
};

function reader(GET, path) {
  return async (query) => {
    const response = await GET(new NextRequest(`http://localhost/api/mcp/${path}?${query}`));
    return { status: response.status, body: await response.json() };
  };
}

const scoped = (path, stubs) => reader(fixture().load(`src/lib/mcp/operations/${path}/operation.ts`, stubs).GET, path);

async function assertRefused(read, rows) {
  for (const [query, message] of rows) {
    const { status, body } = await read(query);
    assert.equal(status, 400, query);
    assert.equal(body.message ?? body.error, message, query);
  }
}

async function assertAccepted(read, queries) {
  for (const query of queries) {
    const { status, body } = await read(query);
    assert.equal(status, 200, `${query} ${JSON.stringify(body)}`);
  }
}

test("tasks refuses oversized board ids and still lists a valid board", async () => {
  const read = scoped("tasks");
  await assertRefused(read, [
    ["project_id=999999999999", `project_id is too large; ${TOO_LARGE}`],
    ["projectId=2147483648", `project_id is too large; ${TOO_LARGE}`],
    ["board_id=999999999999", `board_id is too large; ${TOO_LARGE}`],
    ["ticket_number=HTPR-15&project_id=999999999999", `project_id is too large; ${TOO_LARGE}`],
  ]);
  await assertAccepted(read, ["project_id=15", "board_id=15"]);
});

test("tasks refuses filters it used to ignore and keeps valid and blank ones", async () => {
  const read = scoped("tasks");
  await assertRefused(read, [
    ["project_id=15&has_due_date=1", "has_due_date must be true or false"],
    ["project_id=15&has_comments=yes", "has_comments must be true or false"],
    ["project_id=15&has_attachments=TRUE", "has_attachments must be true or false"],
    ["project_id=15&created_by=abc", "created_by must be a positive integer"],
    ["project_id=15&created_by=7abc", "created_by must be a positive integer"],
    ["project_id=15&sort_by=bogus", "sort_by must be one of createdAt, updatedAt, dueDate, priority, title, id"],
  ]);
  await assertAccepted(read, [
    "project_id=15&has_due_date=true",
    "project_id=15&has_due_date=false&has_comments=false&has_attachments=true",
    "project_id=15&created_by=6&sort_by=title&sort_order=asc",
    "project_id=15&has_due_date=&created_by=&sort_by=",
  ]);
});

test("tasks refuses a limit outside 1 to 100 instead of clamping it", async () => {
  const read = scoped("tasks");
  await assertRefused(read, ["101", "9999", "0", "-1", "abc"].map((value) => [`project_id=15&limit=${value}`, "limit must be an integer between 1 and 100"]));
  for (const [query, limit] of [["project_id=15", 50], ["project_id=15&limit=1", 1], ["project_id=15&limit=100", 100]]) {
    assert.equal((await read(query)).body.limit, limit, query);
  }
});

test("projects refuses a limit outside 1 to 100 and keeps the default", async () => {
  const read = scoped("projects");
  await assertRefused(read, ["abc", "0", "-5", "1.5"].map((value) => [`limit=${value}`, LIMIT]));
  await assertRefused(read, ["101", "99999"].map((value) => [`limit=${value}`, "limit must be at most 100"]));
  for (const [query, limit] of [["", 50], ["limit=", 50], ["limit=1", 1], ["limit=100", 100]]) {
    assert.equal((await read(query)).body.limit, limit, query);
  }
});

test("task search refuses a bad limit and still returns matches", async () => {
  const read = scoped("tasks/search", {
    "@/utils/controllers/search/document": { turbopufferSearchTaskIds: async () => [150] },
    "@/lib/search/serverOperators": { parseSearchWithChipNames: async (text) => ({ text, filters: {} }) },
    "@/lib/search/rankedWhere": {},
    "@/lib/mcp/agents": { mcpVisibleAgentSelect: () => ({}), mapVisibleMcpAgent: () => null },
  });
  await assertRefused(read, ["abc", "0", "-5"].map((value) => [`q=scope&limit=${value}`, LIMIT]));
  await assertRefused(read, ["51", "500"].map((value) => [`q=scope&limit=${value}`, "limit must be at most 50"]));
  await assertAccepted(read, ["q=scope", "q=scope&limit=5", "q=scope&limit=50"]);
});

test("comments refuses a bad limit or sort order and keeps valid paging", async () => {
  const route = loadComments([]);
  for (const [params, message] of [
    [{ limit: "0" }, LIMIT],
    [{ limit: "-5" }, LIMIT],
    [{ limit: "abc" }, LIMIT],
    [{ limit: "101" }, "limit must be at most 100"],
    [{ task_id: "abc" }, "task_id must be a positive integer"],
    [{ sort_order: "bogus" }, "sort_order must be asc or desc"],
  ]) {
    const response = await route.get({ task_id: "100", ...params });
    assert.equal(response.status, 400, JSON.stringify(params));
    assert.equal(response.body.message ?? response.body.error, message);
    assert.equal(route.getQuery(), undefined);
  }
  for (const [params, take, order] of [
    [{}, 50, "desc"],
    [{ limit: "5", sort_order: "ASC" }, 5, "asc"],
    [{ limit: "100", sort: "createdAt:asc" }, 100, "asc"],
  ]) {
    assert.equal((await route.get({ task_id: "100", ...params })).status, 200);
    assert.equal(route.getQuery().take, take);
    assert.deepEqual(route.getQuery().orderBy, [{ createdAt: order }, { id: order }]);
  }
});

test("views refuses a bad limit or oversized board id and names the field", async () => {
  const { GET } = loadModule("src/lib/mcp/operations/view/operation.ts", {
    ...routeStubs,
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      view: { count: async () => 0, findMany: async () => [] },
    } },
    "@/utils/controllers/projects/getAllIncludes": { savedViewBoardAccessWhere: () => ({}) },
    "@/lib/mcp/tasks/services": {},
    "@/lib/mcp/views/services": {},
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {},
  });
  const read = reader(GET, "view");
  await assertRefused(read, [
    ["projectId=15&limit=abc", LIMIT],
    ["projectId=15&limit=0", LIMIT],
    ["projectId=15&limit=-5", LIMIT],
    ["projectId=999999999999", `project_id is too large; ${TOO_LARGE}`],
  ]);
  assert.equal((await read("projectId=15&limit=abc")).body.details.field, "limit");
  await assertAccepted(read, ["projectId=15", "projectId=15&limit=5"]);
});

test("view update refuses a broken JSON body without saving", async () => {
  const saved = [];
  const { PATCH } = loadModule("src/lib/mcp/operations/view/[viewId]/operation.ts", {
    ...routeStubs,
    "@/lib/prisma": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/lib/mcp/views/services": { updateView: async (input) => (saved.push(input), { id: input.viewId }) },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {},
  });
  const patch = (body) => PATCH(
    new NextRequest("http://localhost/api/mcp/view/v1", { method: "PATCH", body }),
    { params: Promise.resolve({ viewId: "v1" }) },
  );
  for (const body of ['{"title":', "[]"]) assert.equal((await patch(body)).status, 400, body);
  assert.equal(saved.length, 0);
  assert.equal((await patch('{"title":"Bugs"}')).status, 200);
  assert.equal(saved[0].title, "Bugs");
});

test("custom fields and webhooks refuse oversized board ids before reading data", async () => {
  const reads = [];
  const customFields = loadModule("src/lib/mcp/operations/custom-fields/operation.ts", {
    ...routeStubs,
    "@/lib/mcp/idempotency/idempotentResponse": {},
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({}) },
    "@/utils/controllers/customFields": { getCustomFieldsForProject: async (id) => (reads.push(id), []) },
  });
  const webhooks = loadModule("src/lib/mcp/operations/webhooks/operation.ts", {
    ...routeStubs,
    "@/lib/api/refusal": { RefusalError: class extends Error {}, refusalOf: () => null },
    "@/lib/webhooks/signingKeyStore": {},
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/mcp/webhooks/ssrfGuard": {},
    "@/lib/agentWebhooks/management": { AgentWebhookInputError: class extends Error {} },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      webhookSubscription: { findMany: async ({ where }) => (reads.push(where.projectId), []) },
    } },
  });
  for (const [route, path] of [[customFields, "custom-fields"], [webhooks, "webhooks"]]) {
    const read = reader(route.GET, path);
    await assertRefused(read, [["project_id=999999999999", `project_id is too large; ${TOO_LARGE}`]]);
    await assertAccepted(read, ["project_id=15"]);
  }
  assert.deepEqual(reads, [15, 15]);
});
