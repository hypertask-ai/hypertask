const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { fixture, configureActor } = require("./helpers/agent-board-scope.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const decisions = loadModule("src/lib/mcp/registry/decisions.ts", {}, options);
const { getDecisionRequestCrudBaseSchema } = loadModule("src/lib/mcp-server/validations/decision-request.validation.ts", {}, options);

const IDENTIFIER_REQUIRED = "Either task_id, ticket_number, or (project_id + unique_index) must be provided";

async function call(method, query, body, prisma = {}) {
  const f = fixture();
  configureActor(f, "human");
  Object.assign(f.prisma, prisma);
  const route = f.load("src/lib/mcp/operations/decisions/operation.ts", { "@/utils/controllers/comments/createCommentService": {} });
  const response = await route[method](new NextRequest(`http://localhost/api/mcp/decisions${query}`, {
    method,
    ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  }));
  return { status: response.status, body: await response.json() };
}

test("REST accepts the statuses and actions the MCP tool publishes", () => {
  const { status, action } = getDecisionRequestCrudBaseSchema().shape;
  const resolveAction = decisions.decisionsResolveOperation.restRequest.shape.action;
  for (const value of status.unwrap().options) assert.equal(decisions.decisionsListOperation.restRequest.parse({ status: value }).status, value);
  assert.deepEqual(action.unwrap().options.filter((value) => resolveAction.safeParse(value).success), ["answer", "cancel"]);
  assert.equal(resolveAction.safeParse("create").error.issues[0].message, "action must be answer or cancel");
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
    const response = await call("POST", "", body);
    assert.deepEqual(response, { status: 400, body: { success: false, error, code: "invalid_field", field } });
  });
}

test("GET /api/mcp/decisions filters by status and checks the ticket before the status", async () => {
  const reads = [];
  const row = { id: 1, taskId: 150, question, options: ["a", "b"], status: "Pending", answer: null, answerNote: null, createdAt: new Date(0), answeredAt: null, commentId: null };
  const prisma = { decisionRequest: { findMany: async (args) => { reads.push(args.where); return [row]; } } };
  const list = (query) => call("GET", `?${query}`, undefined, prisma);
  const listed = await list("task_id=150&status=PENDING");
  assert.equal(listed.status, 200);
  assert.deepEqual(decisions.decisionsListOperation.response.parse(listed.body), listed.body);
  assert.equal(listed.body.decision_requests[0].status, "pending");
  assert.deepEqual(reads, [{ taskId: 150, status: "Pending" }]);
  assert.equal((await list("status=nope")).body.error, IDENTIFIER_REQUIRED);
  assert.equal((await list("task_id=150&status=nope")).body.error, "status must be pending, answered, or cancelled");
  assert.equal((await list("task_id=abc")).body.error, "task_id must be a positive integer");
});
