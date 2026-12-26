const test = require("node:test");
const assert = require("node:assert/strict");
const { z } = require("zod");
const { load } = require("./task-route-loader.cjs");

const user = { id: 6, email: "person@example.test" };
const callerAgent = "caller-agent";

function fixture(surface, { agentId = callerAgent } = {}) {
  const queries = [];
  class NextResponse {
    static json(body, init = {}) { return Object.assign(new NextResponse(), { body, status: init.status ?? 200 }); }
  }
  const prisma = {
    project: { findMany: async () => [{ id: 15 }] },
    section: { findMany: async () => [] },
    task: {
      count: async ({ where }) => { queries.push(where); return 0; },
      findMany: async ({ where }) => { queries.push(where); return []; },
    },
  };
  const mocks = {
    ai: { tool: (definition) => definition },
    "next/server": { NextResponse },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => (agentId ? { user, agentId } : { user }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => true, recordAgentBoardScopeMiss: () => {} },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (request, error) => { throw error; } },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}), projectContentAccessWhere: () => ({}) },
    "@/lib/mcp/agents": { mcpVisibleAgentSelect: () => ({}), mapVisibleMcpAgent: () => undefined },
    "@/lib/agents/visibility": { accessibleAgentWhere: () => ({}) },
    "@/lib/mcp/tasks/mappers": {
      mcpTaskUserCommentCount: true, mcpTaskLabelSelect: {},
      mapTaskAssignee: (row) => row, mapTaskDescriptionContent: () => "",
      mapMcpTaskLabel: ({ label }) => ({ id: label.id, name: label.value || "" }),
    },
    "@/lib/mcp/tasks/resolveTask": { taskIdentifierErrorResponse: () => null },
    "@/lib/mcp/pagination/cursor": { encodeCursor: () => null },
    "@/lib/mcp/priorityFilter": { parsePriorityFilter: () => [] },
    "@/lib/ai/chatStream/request": { statusSchema: z.string(), sortOrderSchema: z.string() },
    "@/lib/ai/tools/helpers": {
      getAccessibleProjectIds: async () => [15], normalizePriorityInput: () => [],
      sanitizeForJson: (value) => value, mapTaskSearchItem: (row) => ({ id: row.id }),
    },
    "@/app/api/ai/chat/stream/bulkTools": { buildSearchTotalMetadata: (total) => ({ total }) },
    "@/utils/controllers/search/document": { turbopufferSearchTaskIds: async () => [] },
    "@/utils/controllers/turbopuffer/turbopufferHelper": {
      searchPreviewText: (text) => text,
      searchTasks: async () => [],
      searchComments: async () => [],
    },
    "@/lib/search/serverOperators": {
      parseSearchWithChipNames: async (query) => ({ text: query, filters: {} }),
    },
    "@/lib/search/rankedWhere": {},
  };
  const files = {
    "MCP list": "src/lib/mcp/operations/tasks/operation.ts",
    "MCP search": "src/lib/mcp/operations/tasks/search/operation.ts",
  };
  const implementation = load(files[surface], mocks);
  return {
    allAssigneePredicates() {
      return queries.map((where) => where.assignees).filter(Boolean);
    },
    async run(params) {
      const response = await implementation.GET({ nextUrl: { searchParams: new URLSearchParams({ ...(surface === "MCP search" ? { q: "Assignment" } : {}), ...params }) } });
      assert.equal(response.status, 200);
      assert.equal(response.body.success, true);
      return response.body;
    },
  };
}

for (const surface of ["MCP list", "MCP search"]) {
  test(`${surface} assignee=me as an agent filters by that agent's assignment`, async () => {
    const f = fixture(surface);
    await f.run({ assigned_to: "me" });
    const filters = f.allAssigneePredicates();
    assert.ok(filters.length > 0, "the handler must filter on an assignee");
    for (const filter of filters) assert.deepEqual(filter, { some: { agentId: callerAgent } });
  });

  test(`${surface} assignee=me as a person matches the person's own rows only`, async () => {
    const f = fixture(surface, { agentId: null });
    await f.run({ assigned_to: "me" });
    const filters = f.allAssigneePredicates();
    assert.ok(filters.length > 0);
    for (const filter of filters) assert.deepEqual(filter, { some: { userId: user.id, agentId: null } });
  });

  test(`${surface} unassigned is unchanged for an agent`, async () => {
    const f = fixture(surface);
    await f.run({ assigned_to: "unassigned" });
    const filters = f.allAssigneePredicates();
    assert.ok(filters.length > 0);
    for (const filter of filters) assert.deepEqual(filter, { none: {} });
  });

  test(`${surface} an explicit user id is unchanged for an agent`, async () => {
    const f = fixture(surface);
    await f.run({ assigned_to: "6" });
    const filters = f.allAssigneePredicates();
    assert.ok(filters.length > 0);
    for (const filter of filters) assert.deepEqual(filter, { some: { userId: { in: [6] }, agentId: null } });
  });
}
