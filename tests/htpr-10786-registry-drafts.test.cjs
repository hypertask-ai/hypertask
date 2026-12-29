const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { fixture, configureActor } = require("./helpers/agent-board-scope.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const drafts = loadModule("src/lib/mcp/registry/drafts.ts", {}, options);
const { CreateDraftInputSchema, getDraftCrudBaseSchema } = loadModule("src/lib/mcp-server/validations/draft.validation.ts", {}, options);

async function call(file, method, { query = "", body, draftId, model = {} } = {}) {
  const f = fixture();
  configureActor(f, "human");
  f.prisma.drafts = model;
  const route = f.load(`src/lib/mcp/operations/drafts/${file}operation.ts`);
  const request = new NextRequest(`http://localhost/api/mcp/drafts?${query}`, { method, body: body && JSON.stringify(body) });
  const response = await route[method](request, { params: Promise.resolve({ draft_id: draftId }) });
  return { status: response.status, body: await response.json() };
}

test("REST and MCP drafts share the registry schemas", () => {
  const operations = Object.entries(drafts).filter(([name]) => name.endsWith("Operation"));
  assert.equal(operations.length, 5);
  for (const [name, operation] of operations) assert.equal(operation.request, getDraftCrudBaseSchema(), name);
  const draftType = drafts.draftsCreateOperation.restRequest.shape.draft_type;
  assert.equal(getDraftCrudBaseSchema().shape.draft_type.unwrap().unwrap(), draftType);
  assert.equal(CreateDraftInputSchema.shape.draft_type.unwrap(), draftType);
});

test("legacy REST inputs still parse to the same values", () => {
  const { draftsListOperation, draftsUpdateOperation } = drafts;
  assert.deepEqual(draftsListOperation.restRequest.parse({ task_id: "42abc", unique_index: "x", project_id: "" }), { task_id: 42, unique_index: null, project_id: null });
  assert.equal(draftsUpdateOperation.restPath.parse({ draft_id: "7" }).draft_id, 7);
});

test("GET lists drafts for the requested ticket", async () => {
  const row = { id: 5, taskId: 150, type: "Comment", content: "<p>Hi</p>", updatedAt: new Date(0) };
  const listed = await call("", "GET", { query: "task_id=150", model: { findMany: async ({ where }) => (where.taskId === 150 ? [row] : []) } });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.success, true);
  assert.deepEqual(listed.body.drafts.map(({ id, text }) => [id, text]), [[5, "<p>Hi</p>"]]);
  assert.deepEqual(drafts.draftsListOperation.response.parse(listed.body), listed.body);
  assert.equal((await call("", "GET")).status, 400);
});

test("POST keeps plain text and its refusals", async () => {
  const model = { findFirst: async () => null, create: async ({ data }) => ({ id: 5, ...data, updatedAt: new Date(0) }) };
  const created = await call("", "POST", { model, body: { task_id: 150, draft_type: "comment", text: " plain " } });
  assert.equal(created.status, 201);
  assert.equal(created.body.draft.text, " plain ");
  for (const [body, message] of [
    [{ task_id: 150 }, 'draft_type must be "description" or "comment"'],
    [{ task_id: 150, draft_type: "comment", text: " " }, "text is required and must be a non-empty string"],
  ]) assert.deepEqual(await call("", "POST", { body }), { status: 400, body: { success: false, error: "Validation error", message } });
});

test("draft id routes refuse a bad id and empty text", async () => {
  const invalidId = { status: 400, body: { success: false, error: "Invalid draft_id", message: "draft_id must be a positive integer" } };
  for (const draftId of ["abc", "0", "-1"]) {
    assert.deepEqual(await call("[draft_id]/", "PATCH", { draftId, body: { text: "x" } }), invalidId);
    assert.deepEqual(await call("[draft_id]/", "DELETE", { draftId }), invalidId);
  }
  const empty = await call("[draft_id]/", "PATCH", { draftId: "7", body: { text: "" } });
  assert.deepEqual([empty.status, empty.body.message], [400, "text is required and must be a non-empty string"]);
});

test("POST refuses malformed identifiers with 400 before any lookup", async () => {
  const draft = { draft_type: "comment", text: "x" };
  for (const field of ["task_id", "unique_index", "project_id"]) {
    for (const value of ["abc", "150", 0, -1, 1.5, 2147483648, true, [150], {}]) {
      const { status, body } = await call("", "POST", { body: { ...draft, ticket_number: "HTPR-15", [field]: value } });
      const message = `${field} must be a positive integer no larger than 2147483647`;
      assert.deepEqual([status, body], [400, { success: false, error: "Validation error", message }], `${field}=${JSON.stringify(value)}`);
    }
  }
  for (const ticket_number of [15, ["HTPR-15"], "HTPR-15\0"]) {
    const { status, body } = await call("", "POST", { body: { ...draft, ticket_number } });
    assert.deepEqual([status, body.message], [400, "ticket_number must be a string without NUL characters"]);
  }
});

test("POST still accepts null for identifiers the caller leaves out", async () => {
  const model = { findFirst: async () => null, create: async ({ data }) => ({ id: 5, ...data, updatedAt: new Date(0) }) };
  const body = { task_id: 150, ticket_number: null, unique_index: null, project_id: null, draft_type: "comment", text: "x" };
  assert.equal((await call("", "POST", { model, body })).status, 201);
});
