const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { fixture, configureActor } = require("./helpers/agent-board-scope.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const decisions = loadModule("src/lib/mcp/registry/decisions.ts", {}, options);
const drafts = loadModule("src/lib/mcp/registry/drafts.ts", {}, options);
const reports = loadModule("src/lib/mcp/registry/reports.ts", {}, options);
const validations = "src/lib/mcp-server/validations";
const { getDecisionRequestCrudBaseSchema } = loadModule(`${validations}/decision-request.validation.ts`, {}, options);
const { CreateDraftInputSchema, getDraftCrudBaseSchema } = loadModule(`${validations}/draft.validation.ts`, {}, options);
const { getReportCrudBaseSchema } = loadModule(`${validations}/report.validation.ts`, {}, options);

const IDENTIFIER_REQUIRED = "Either task_id, ticket_number, or (project_id + unique_index) must be provided";

async function call(file, method, target, body, { stubs = {}, params, prisma = {} } = {}) {
  const f = fixture();
  configureActor(f, "human");
  Object.assign(f.prisma, prisma);
  const route = f.load(`src/lib/mcp/operations/${file}`, stubs);
  const request = new NextRequest(`http://localhost/api/mcp/${target}`, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const response = await route[method](request, { params: Promise.resolve(params ?? {}) });
  return { status: response.status, body: await response.json() };
}

test("every operation exposes the schema its MCP tool publishes", () => {
  for (const [registry, schema] of [
    [decisions, getDecisionRequestCrudBaseSchema()],
    [drafts, getDraftCrudBaseSchema()],
    [reports, getReportCrudBaseSchema()],
  ]) {
    const operations = Object.entries(registry).filter(([name]) => name.endsWith("Operation"));
    assert.ok(operations.length >= 4);
    for (const [name, operation] of operations) assert.equal(operation.request, schema, name);
  }
});

test("REST and MCP share the same field schemas", () => {
  const decision = getDecisionRequestCrudBaseSchema().shape;
  assert.equal(decisions.decisionsListOperation.restRequest.shape.status.unwrap().out, decision.status.unwrap());
  assert.equal(decisions.decisionsResolveOperation.restRequest.shape.note.in.unwrap(), decision.note);

  const draftType = drafts.draftsCreateOperation.restRequest.shape.draft_type;
  assert.equal(getDraftCrudBaseSchema().shape.draft_type.unwrap().unwrap(), draftType);
  assert.equal(CreateDraftInputSchema.shape.draft_type.unwrap(), draftType);

  const { description } = getReportCrudBaseSchema().shape;
  assert.equal(reports.reportsCreateOperation.restRequest.shape.description, description);
  assert.equal(reports.reportsUpdateOperation.restRequest.shape.description, description);
});

test("legacy REST inputs still parse to the same values", () => {
  const { restTask, restRequest } = decisions.decisionsCreateOperation;
  const none = { task_id: null, ticket_number: null, project_id: null, unique_index: null };
  assert.deepEqual(restTask.parse({ task_id: "42", ticket_number: " HTPR-1 ", project_id: 0 }), { ...none, ticket_number: "HTPR-1" });
  assert.deepEqual(restRequest.parse({ question: " Ship? ", options: [" Yes ", "No"], extra: 1 }), { question: "Ship?", options: ["Yes", "No"] });
  assert.equal(decisions.decisionsListOperation.restRequest.parse({ status: " Answered " }).status, "answered");
  const resolve = decisions.decisionsResolveOperation.restRequest;
  assert.equal(resolve.parse({ action: "answer", selected_option: " Yes ", note: null }).note, null);
  assert.equal(resolve.parse({ action: "answer", selected_option: "Yes" }).note, null);
  assert.equal(resolve.parse({ action: "answer", selected_option: "Yes", note: " ok " }).note, "ok");

  const plainText = { draft_type: "comment", text: " plain text ", task_id: "", ticket_number: "HTPR-1" };
  assert.deepEqual(drafts.draftsCreateOperation.restRequest.parse({ ...plainText, extra: 1 }), plainText);
  assert.deepEqual(drafts.draftsListOperation.restRequest.parse({ task_id: "42abc", unique_index: "x" }), { task_id: 42, unique_index: null, project_id: null });
  assert.equal(drafts.draftsUpdateOperation.restPath.parse({ draft_id: "7x" }).draft_id, 7);

  const report = { project_id: 15, slug: "Not Normalized", title: "", description: null, body_html: "" };
  assert.deepEqual(reports.reportsCreateOperation.restRequest.parse({ ...report, extra: 1 }), report);
  assert.deepEqual(reports.reportsVelocityOperation.restRequest.parse({ project_id: "15" }), { project_id: 15, range: null });
  for (const project_id of [15, "15"]) {
    assert.deepEqual(reports.reportsStatusUpdateOperation.restRequest.parse({ project_id, range: 7 }), { project_id: 15, range: null });
  }
});

const question = "Ship it?";
for (const [body, error, field] of [
  [{}, IDENTIFIER_REQUIRED, "task_id/ticket_number"],
  [{ task_id: "150", question, options: ["a", "b"] }, IDENTIFIER_REQUIRED, "task_id/ticket_number"],
  [{ task_id: 150 }, "question is required", "question"],
  [{ task_id: 150, question: "q".repeat(2001) }, "question may be at most 2000 characters", "question"],
  [{ task_id: 150, question }, "options must be an array of strings", "options"],
  [{ task_id: 150, question, options: [""] }, "options must contain between 2 and 10 items", "options"],
  [{ task_id: 150, question, options: ["a", 5] }, "each option must be a non-empty string", "options"],
  [{ task_id: 150, question, options: ["a", "b".repeat(201)] }, "each option may be at most 200 characters", "options"],
  [{ task_id: 150, question, options: ["a", " a "] }, "options must not contain duplicates", "options"],
]) {
  test(`POST /api/mcp/decisions keeps its refusal: ${error} (${Object.keys(body).join(", ") || "empty"})`, async () => {
    const stubs = { "@/utils/controllers/comments/createCommentService": {} };
    const response = await call("decisions/operation.ts", "POST", "decisions", body, { stubs });
    assert.deepEqual(response, { status: 400, body: { success: false, error, code: "invalid_field", field } });
  });
}

test("GET /api/mcp/decisions filters by status and checks the ticket before the status", async () => {
  const reads = [];
  const prisma = { decisionRequest: { findMany: async (args) => { reads.push(args.where); return []; } } };
  const stubs = { "@/utils/controllers/comments/createCommentService": {} };
  const list = (query) => call("decisions/operation.ts", "GET", `decisions?${query}`, undefined, { stubs, prisma });
  assert.deepEqual(await list("task_id=150&status=PENDING"), { status: 200, body: { success: true, decision_requests: [] } });
  assert.deepEqual(reads, [{ taskId: 150, status: "Pending" }]);
  assert.equal((await list("status=nope")).body.error, IDENTIFIER_REQUIRED);
  assert.equal((await list("task_id=150&status=nope")).body.error, "status must be pending, answered, or cancelled");
  assert.equal((await list("task_id=abc")).body.error, "task_id must be a positive integer");
});

test("POST /api/mcp/drafts keeps plain text and its refusals", async () => {
  const writes = [];
  const prisma = { drafts: { findFirst: async () => null, create: async ({ data }) => { writes.push(data); return { id: 5, ...data, updatedAt: new Date(0) }; } } };
  const post = (body) => call("drafts/operation.ts", "POST", "drafts", body, { prisma });
  const created = await post({ task_id: 150, draft_type: "comment", text: " plain " });
  assert.equal(created.status, 201);
  assert.deepEqual(drafts.draftsCreateOperation.response.parse(created.body), created.body);
  assert.equal(writes[0].content, " plain ");
  for (const [body, message] of [
    [{ task_id: 150, text: "x" }, 'draft_type must be "description" or "comment"'],
    [[], 'draft_type must be "description" or "comment"'],
    [{ task_id: 150, draft_type: "comment", text: " " }, "text is required and must be a non-empty string"],
  ]) {
    assert.deepEqual(await post(body), { status: 400, body: { success: false, error: "Validation error", message } });
  }
  assert.deepEqual(await post({ draft_type: "comment", text: "x" }), { status: 400, body: { success: false, error: IDENTIFIER_REQUIRED } });
});

test("report routes keep their missing_field and invalid_field refusals", async () => {
  const updates = [];
  const row = { id: 3, projectId: 15, slug: "weekly", title: "Weekly", description: null, bodyHtml: "<p>x</p>", createdAt: new Date(0), updatedAt: new Date(0) };
  const stubs = {
    "@/utils/controllers/reports/reportService": {
      updateReport: async (input) => { updates.push(input); return row; },
      getReportUrl: () => "/report/15/weekly",
      ReportValidationError: class extends Error {},
    },
  };
  const update = (body) => call("reports/update/operation.ts", "POST", "reports/update", body, { stubs });
  const list = (query) => call("reports/list/operation.ts", "GET", `reports/list${query}`, undefined, { stubs });
  const saved = await update({ project_id: 15, slug: "weekly", description: null });
  assert.equal(saved.status, 200);
  assert.deepEqual(reports.reportsUpdateOperation.response.parse(saved.body), saved.body);
  assert.deepEqual([updates[0].projectId, updates[0].title, updates[0].description], [15, undefined, null]);
  for (const [response, code, field, error] of [
    [await update({ slug: "weekly" }), "missing_field", "project_id", "project_id must be a positive integer"],
    [await update({ project_id: "15", slug: "weekly" }), "invalid_field", "project_id", "project_id must be a positive integer"],
    [await update({ project_id: 15 }), "missing_field", "slug", "slug must be a string"],
    [await update({ project_id: 15, slug: "weekly", description: 5 }), "invalid_field", "description", "description must be a string or null"],
    [await list(""), "missing_field", "project_id", "project_id must be a positive integer"],
    [await list("?project_id=abc"), "invalid_field", "project_id", "project_id must be a positive integer"],
  ]) {
    assert.deepEqual(response, { status: 400, body: { success: false, error, code, field } });
  }
});
