const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { setup: setupComments } = require("./helpers/comment-routing.cjs");
const { load } = require("./task-route-loader.cjs");

const AGENT_A = "scope-agent";
const AGENT_B = "second-agent";
const HEADERS = { "Content-Type": "application/json", "Idempotency-Key": "shared-key" };

async function listTasks(query) {
  const { GET } = fixture().load("src/lib/mcp/operations/tasks/operation.ts");
  const response = await GET(new NextRequest(`http://localhost/api/mcp/tasks?${query}`));
  return { status: response.status, type: response.headers.get("content-type"), body: await response.json() };
}

for (const query of ["fields=bogus", "project_id=15&fields=title,bogus", "ticket_number=HTPR-15&fields=bogus"]) {
  test(`GET tasks?${query} answers 400 and names the unknown field`, async () => {
    const { status, type, body } = await listTasks(query);
    assert.equal(status, 400);
    assert.match(type, /^application\/problem\+json/);
    assert.equal(body.code, "invalid_field");
    assert.equal(body.field, "fields");
    assert.equal(body.status, 400);
    assert.equal(body.instance, "/api/mcp/tasks");
    assert.match(body.detail, /\(not known: bogus\)$/);
    for (const field of ["ticket", "ticketNumber", "title"]) assert.ok(body.allowed_values.includes(field), field);
  });
}

test("GET tasks refuses a detail-only field on a list and accepts list-only fields there", async () => {
  assert.equal((await listTasks("project_id=15&fields=pullRequests")).status, 400);
  assert.equal((await listTasks("project_id=15&fields=commentCount,link.url")).status, 200);
});

test("GET tasks returns the requested fields under the requested names", async () => {
  for (const [fields, row] of [
    ["ticket,title", { ticket: "HTPR-15", title: "Task 15" }],
    ["ticketNumber,title", { ticketNumber: "HTPR-15", title: "Task 15" }],
    ["ticket_number", { ticket_number: "HTPR-15" }],
  ]) {
    const { status, body } = await listTasks(`project_id=15&fields=${fields}`);
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body.tasks, [row]);
  }
});

test("GET tasks keeps whole rows when no fields are asked", async () => {
  for (const query of ["project_id=15", "project_id=15&fields="]) {
    const { status, body } = await listTasks(query);
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.tasks[0].ticketNumber, "HTPR-15");
    assert.equal(body.tasks[0].boardId, 15);
    assert.equal("ticket" in body.tasks[0], false);
  }
});

test("GET tasks refuses malformed ids and still reads well-formed ones", async () => {
  for (const [name, values] of [
    ["task_id", ["150abc", "150.9", "150,junk", "junk", "0", "-1", ",", "2147483648"]],
    ["unique_index", ["1abc", "1.5", "junk", "0", "2147483648"]],
  ]) {
    for (const value of values) {
      const { status, body } = await listTasks(`project_id=15&${name}=${encodeURIComponent(value)}`);
      assert.equal(status, 400, `${name}=${value}`);
      assert.ok(body.message.startsWith(name), body.message);
    }
  }
  for (const query of ["task_id=150", "task_id=150,%20150,", "project_id=15&unique_index=1"]) {
    assert.equal((await listTasks(query)).status, 200, query);
  }
});

function sharedStore() {
  const cached = new Map();
  const redis = {
    get: async (key) => cached.get(key) ?? null,
    set: async (key, value) => { cached.set(key, value); return "OK"; },
    eval: async (_script, _keyCount, key, _claim, next) => { cached.set(key, next); return 1; },
  };
  return load("src/lib/mcp/idempotency/idempotencyStore.ts", {
    "@/lib/redis": { getRedis: async () => redis },
    "./authorizeReplay": { authorizeIdempotencyReplay: async () => {}, IdempotencyAccessError: class extends Error {} },
  });
}

function routeStubs(store, agentId) {
  const ctx = { user: { id: 6, email: "owner@example.invalid" }, agentId, teamScope: null };
  return {
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ctx,
      checkMcpRouteRateLimit: async () => null,
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }),
    },
    "@/lib/mcp/auth": { validateMcpAuth: async () => ctx, checkMcpRateLimit: async () => null },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/mcp/idempotency/idempotencyStore": store,
    "@/lib/mcp/tasks/resolveTask": {
      validateTaskIdentifier: () => ({ valid: true }),
      findTaskByIdentifier: async () => ({ id: 150, projectId: 15 }),
      taskIdentifierErrorResponse: () => null,
    },
    "@/lib/mcp/operations/pages/helpers": {
      canAccessProject: async () => true,
      getPageUrl: (publicId) => `https://app.hypertask.ai/page/${publicId}`,
      isRequestBody: (body) => body !== null && typeof body === "object",
      parsePositiveInteger: (value) => (Number.isInteger(value) && value > 0 ? value : null),
    },
  };
}

async function post(POST, body) {
  const response = await POST(new NextRequest("http://localhost/api/mcp/write", {
    method: "POST", headers: HEADERS, body: JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
}

const directWrites = {
  "tasks/create": (store, agentId, wrote) => {
    const { POST } = load("src/lib/mcp/operations/tasks/create/operation.ts", {
      ...routeStubs(store, agentId),
      "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null },
      "@/lib/mcp/tasks/services": {
        validateProjectAccess: async () => ({ project: { uniqueIdentifier: "HTPR", teamId: null } }),
        getSectionForTask: async () => ({ section: { id: 1, section_title: "Todo" } }),
        validateParentTask: async () => ({}),
        createTask: async ({ title }) => { wrote(); return { id: 150, title }; },
      },
      "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => true },
      "@/lib/mcp/tasks/mappers": { mapTaskToDetail: (task) => task },
      "@/lib/prisma": { default: {} },
      "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (text) => text },
      "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (text) => text },
      "@/lib/mcp/operationContext": { getMcpOperationContext: () => null },
      "@/lib/mcp/tasks/validators": { validateCreateTaskBody: (body) => ({ valid: true, data: body }) },
      "@/lib/mcp/tasks/composeCreate": {},
    });
    return post(POST, { project_id: 15, title: "Shared", description: "Same body" });
  },
  "tasks/update": (store, agentId, wrote) => {
    const { POST } = load("src/lib/mcp/operations/tasks/update/operation.ts", {
      ...routeStubs(store, agentId),
      "@/lib/prisma": { default: {} },
      "@/lib/mcp/tasks/agentMutationLeaseAdoption": { withAdoptedAgentMutationLease: async (_db, _actor, run) => run() },
      "@/lib/mcp/tasks/updateTask": {
        executeTaskUpdate: async ({ persist }) => ({
          response: Response.json(await persist(async () => { wrote(); return { success: true, tasks: [{ id: 150 }] }; })),
        }),
      },
    });
    return post(POST, { task_id: 150, title: "Shared" });
  },
  comments: async (store, agentId, wrote) => {
    const route = setupComments({ agentId, idempotencyStore: store });
    const response = await route.post({ kind: "qa" }, HEADERS["Idempotency-Key"]);
    route.calls.comments.forEach(wrote);
    return response;
  },
  "pages/create": (store, agentId, wrote) => {
    const { POST } = load("src/lib/mcp/operations/pages/create/operation.ts", {
      ...routeStubs(store, agentId),
      "@/lib/mcp/featureCatalog": { getFeaturePageWarnings: async () => [] },
      "@/utils/controllers/pages/pageService": {
        createPage: async ({ title }) => { wrote(); return { id: 3, publicId: "shared-page", title, version: 1 }; },
      },
      "@/utils/controllers/pages/standaloneContent": { storedPageContentType: async ({ contentType }) => contentType },
    });
    return post(POST, { task_id: 150, title: "Shared", content: "Same body" });
  },
  "reports/create": (store, agentId, wrote) => {
    const { POST } = load("src/lib/mcp/operations/reports/create/operation.ts", {
      ...routeStubs(store, agentId),
      "@/utils/controllers/reports/reportService": {
        createReport: async (report) => { wrote(); return { id: 4, ...report }; },
        getReportUrl: (projectId, slug) => `https://app.hypertask.ai/report/${projectId}/${slug}`,
        REPORT_CAPABILITIES: "",
        ReportValidationError: class extends Error {},
      },
    });
    return post(POST, { project_id: 15, slug: "shared", title: "Shared", body_html: "<p>Same body</p>" });
  },
  "teams/[teamId]/boards": async (store, agentId, wrote) => {
    const f = fixture();
    f.user.agents.push({ ...f.agent, id: AGENT_B });
    f.projects[0].members.push({ userId: 6, agentId: AGENT_B, status: "Accepted", agent: f.user.agents[1] });
    f.state.ctx.agentId = agentId;
    f.prisma.member_Team = { findFirst: async () => ({ id: 1 }) };
    const { POST } = f.load("src/lib/mcp/operations/teams/[teamId]/boards/operation.ts", {
      "@/lib/auth/agentScope": { ...f.scope, agentScopeEnforced: () => false },
      "@/lib/mcp/idempotency/idempotencyStore": store,
      "@/lib/mcp/agents/scopes": { requireRole: async () => null, getAgentRole: async () => "admin" },
    });
    const createBoardFromManifest = async () => {
      wrote();
      return { board: { id: 15 }, sections: [], labels: [], tasks: [] };
    };
    return post(
      (request) => POST(request, { params: Promise.resolve({ teamId: "team" }) }, { createBoardFromManifest }),
      { title: "Shared", sections: [{ title: "Todo" }] },
    );
  },
};

for (const [name, write] of Object.entries(directWrites)) {
  test(`${name}: two agents of one owner sharing an Idempotency-Key each write once`, async () => {
    const store = sharedStore();
    const writers = [];
    const send = async (agentId) => {
      const { status, body } = await write(store, agentId, () => writers.push(agentId));
      assert.ok(status >= 200 && status < 300, `${status} ${JSON.stringify(body)}`);
      return body.idempotent_replayed === true;
    };
    assert.equal(await send(AGENT_A), false);
    assert.equal(await send(AGENT_B), false);
    assert.equal(await send(AGENT_A), true);
    assert.equal(await send(AGENT_B), true);
    assert.deepEqual(writers, [AGENT_A, AGENT_B]);
  });
}
