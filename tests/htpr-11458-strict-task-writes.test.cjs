const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const { load } = require("./task-route-loader.cjs");

const OPS = "src/lib/mcp/operations";
const TEAM_ID = "0b7e6a52-3c1d-4f7a-9a51-6f0f3f1c2d4e";
const user = { id: 6, email: "fixture@example.invalid", displayName: "Fixture", photoURL: null };

function sender(POST, path, base) {
  return async (fields) => {
    const response = await POST(new NextRequest(`https://app.hypertask.ai/api/mcp/${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...base, ...fields }),
    }));
    return { status: response.status, body: await response.json() };
  };
}

function createRoute() {
  const created = [];
  const { POST } = loadModule(`${OPS}/tasks/create/operation.ts`, {
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/media/inlineAgentImages.server": { inlineAgentImagesForUser: async (html) => html },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user }),
      checkMcpRouteRateLimit: async () => null,
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }),
    },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: async () => ({ project: { uniqueIdentifier: "X", teamId: 1 } }),
      getSectionForTask: async (_projectId, sectionId) => ({ section: { id: sectionId ?? 5, section_title: "To do" } }),
      validateParentTask: async () => ({}),
      validateProjectMemberIds: async () => ({ invalidIds: [] }),
      createTask: async (task) => (created.push(task), { id: 1 }),
    },
    "@/lib/mcp/tasks/mappers": { mapTaskToDetail: (task) => task },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: async () => true },
    "@/lib/flags": stubFlags({}),
    "@/lib/prisma": { default: {} },
  });
  return { created, post: sender(POST, "tasks/create", { project_id: 15, title: "x" }) };
}

function updateRoute() {
  const reads = [];
  const sections = [];
  const auth = { checkMcpRateLimit: async () => null, validateMcpAuth: async () => ({ user, agentId: null, teamScope: null }) };
  const { POST } = load(`${OPS}/tasks/update/operation.ts`, {
    "@/lib/prisma": { default: {
      user: { findUnique: async () => user },
      task: { findMany: async () => (reads.push("task"), [{ id: 1, projectId: 15, sectionId: 10, status: "Normal" }]) },
      section: { findUnique: async ({ where }) => (sections.push(where.id), { projectId: 15, section_title: "Doing" }) },
    } },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/lib/mcp/auth": auth,
    "@/lib/mcp/tasks/agentMutationLeaseAdoption": { withAdoptedAgentMutationLease: (_db, _actor, run) => run() },
    "@/lib/mcp/idempotency/idempotencyStore": {
      IdempotencyAccessError: class extends Error {}, IdempotencyInProgressError: class extends Error {},
      normalizeIdempotencyKey: () => null, withIdempotency: (_operation, _userId, _key, _body, run) => run(),
    },
    "@/lib/auth/session": { signSession: () => "test-session", SESSION_COOKIE: "session" },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null },
    "@/lib/mcp/tasks/mappers": { taskDetailInclude: () => ({}), mapTaskToDetail: (task) => task },
    "@/lib/mcp/tasks/broadcastTaskUpdates": { broadcastTaskUpdates: async () => {} },
    "@/lib/agents/activityAttribution": {},
    "@/lib/pullRequests/taskPullRequests": { PullRequestLinkError: class extends Error {} },
    "@/lib/pullRequests/githubPullRequests": {},
    "@/lib/mcp/tasks/services": {},
    "@/utils/controllers/assignees/assign": {},
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/urls/extractUrlsFromContent": {},
    "@/utils/helperFunctions/sanitizeRichHtml": {},
    "@/utils/helperFunctions/markdownToHtml": {},
    "@/lib/flags": stubFlags({}),
  });
  return { reads, sections, post: sender(POST, "tasks/update", { task_id: 1, title: "x" }) };
}

for (const [name, route] of [["create", createRoute], ["update", updateRoute]]) {
  test(`tasks/${name} names an unknown field and suggests the accepted one on real and dry runs`, async () => {
    for (const dryRun of [{}, { dry_run: true }]) {
      const harness = route();
      const { status, body } = await harness.post({ ...dryRun, prioritty: "high" });
      assert.deepEqual([status, body.code, body.field, body.status, body.would], [400, "invalid_field", "prioritty", 400, undefined]);
      assert.match(body.detail, /^Unknown field "prioritty"\. Did you mean "priority"\? Accepted fields: /);
      for (const field of ["priority", "section_id", "sectionId"]) assert.ok(body.detail.includes(` ${field},`) || body.detail.endsWith(` ${field}.`), field);
      assert.equal(body.valid, dryRun.dry_run ? false : undefined);
      assert.deepEqual(harness.created ?? harness.reads, []);
    }
  });

  test(`tasks/${name} names every unknown field`, async () => {
    const { status, body } = await route().post({ dueDate: "2027-01-01", assigneeId: 6, zzz: 1 });
    assert.equal(status, 400);
    assert.match(body.detail, /"dueDate"\. Did you mean "due_date"\?.*"assigneeId".*Unknown field "zzz"\. Accepted fields: /);
  });

  test(`tasks/${name} refuses two different sections and accepts the same one twice`, async () => {
    const conflict = await route().post({ dry_run: true, section_id: 4309, sectionId: 4310 });
    assert.deepEqual([conflict.status, conflict.body.code, conflict.body.valid], [400, "invalid_field", false]);
    assert.match(conflict.body.detail, /(section_id and sectionId|sectionId and section_id) are the same field/);
    assert.equal((await route().post({ dry_run: true, section_id: 4309, sectionId: 4309 })).status, 200);
  });
}

test("tasks/create places the task with either section spelling", async () => {
  for (const field of ["section_id", "sectionId"]) {
    const { created, post } = createRoute();
    const { status, body } = await post({ [field]: 4309, dry_run: true });
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.would.section_id, 4309);
    assert.equal("sectionId" in body.would, false);
    assert.equal((await post({ [field]: 4309 })).status, 200);
    assert.deepEqual(created.map(({ sectionId }) => sectionId), [4309]);
  }
});

test("tasks/update moves the task with either section spelling", async () => {
  for (const field of ["section_id", "sectionId"]) {
    const { sections, post } = updateRoute();
    const { status, body } = await post({ [field]: 4309, dry_run: true });
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body.would, { task_ids: [1], request: { task_id: 1, title: "x", sectionId: 4309 } });
    assert.deepEqual(sections, [4309]);
  }
});

test("tasks/update reads id as task_id, because the MCP tool forwards it", async () => {
  for (const ids of [{ id: 1, task_id: undefined }, { id: 1, task_id: 1 }]) {
    const { status, body } = await updateRoute().post({ ...ids, dry_run: true });
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body.would, { task_ids: [1], request: { task_id: 1, title: "x" } });
  }
  const conflict = await updateRoute().post({ id: 2, dry_run: true });
  assert.deepEqual([conflict.status, conflict.body.field], [400, "id"]);
});

test("tasks/update keeps every field that live callers send", async () => {
  const { tasksUpdateAcceptedFields, tasksUpdateFieldAliases } = loadModule("src/lib/mcp/registry/tasks-update.ts");
  const { readTaskWriteBody } = loadModule("src/lib/mcp/registry/task-write-body.ts");
  const sent = {
    ticket_number: "HTPR-1", add_labels: ["a"], remove_labels: ["b"], skip_if_labels_present: ["c"], expected_section_id: 1,
    expected_updated_at: "2026-12-01T00:00:00.000Z", pull_request_url: null, risk_level: "low", acceptance_criteria: "x", verify_command: "y",
  };
  assert.deepEqual(readTaskWriteBody(sent, tasksUpdateAcceptedFields, tasksUpdateFieldAliases), { ok: true, body: sent });
});

function timeReport() {
  const reads = [];
  const { GET } = fixture().load(`${OPS}/time/report/operation.ts`, {
    "@/lib/timeTracking": { listReport: async (_userId, filters) => (reads.push(filters), []) },
  });
  const read = async (query) => {
    const response = await GET(new NextRequest(`https://app.hypertask.ai/api/mcp/time/report?${query}`));
    return { status: response.status, body: await response.json() };
  };
  return { read, reads };
}

test("the time report refuses a reversed range and keeps a single moment", async () => {
  const { read, reads } = timeReport();
  const { status, body } = await read("from=2026-12-10&to=2026-12-01");
  assert.deepEqual([status, body.code, body.field, body.detail], [400, "invalid_field", "from", "from must be on or before to"]);
  assert.deepEqual(reads, []);
  for (const query of ["from=2026-12-01&to=2026-12-01", "from=2026-12-10", "to=2026-12-01"]) assert.equal((await read(query)).status, 200, query);
});

test("the time report refuses blank filters and a malformed team", async () => {
  const { read, reads } = timeReport();
  const blanks = ["from", "to", "board", "user", "team", "running"].flatMap((field) => [[field, ""], [field, "%20"]]);
  for (const [field, value] of [...blanks, ["team", "abc"], ["team", "15"]]) {
    const { status, body } = await read(`${field}=${value}`);
    assert.deepEqual([status, body.code, body.field], [400, "invalid_field", field], `${field}=${value}`);
  }
  assert.deepEqual(reads, []);
  assert.equal((await read(`team=${TEAM_ID}`)).status, 200);
  assert.equal(reads[0].teamId, TEAM_ID);
});

test("the time report refuses a board the caller cannot open", async () => {
  const { read, reads } = timeReport();
  const { status, body } = await read("board=2128");
  assert.deepEqual([status, body.code, body.field, body.detail], [403, "forbidden", "board", "Project not found or access denied"]);
  assert.deepEqual(reads, []);
  assert.equal((await read("board=15")).status, 200);
});
