const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { setup } = require("./helpers/comment-routing.cjs");

const options = { cache: new Map() };
const load = (file) => loadModule(file, {}, options);
const { commentsCreateOperation } = load("src/lib/mcp/registry/comments-create.ts");
const { tasksUpdateOperation } = load("src/lib/mcp/registry/tasks-update.ts");
const { getAddCommentBaseSchema } = load("src/lib/mcp-server/validations/comment.validation.ts");
const { getUpdateTaskBaseSchema } = load("src/lib/mcp-server/validations/task.validation.ts");

for (const [operation, mcpSchema, restOnly, path] of [
  [commentsCreateOperation, getAddCommentBaseSchema(), ["id", "task_id", "ticket_number", "unique_index", "project_id", "mentions"], "/api/mcp/comments"],
  [tasksUpdateOperation, getUpdateTaskBaseSchema(), ["id", "task_id", "ticket_number", "unique_index", "project_id", "description", "priority", "sectionId", "labels", "assignee", "parent_task_id"], "/api/mcp/tasks/update"],
]) test(`${path} shares the registry fields between REST and MCP`, () => {
  const { attachments, ...mcpFields } = mcpSchema.shape;
  assert.ok(attachments);
  assert.deepEqual(Object.keys(mcpFields), Object.keys(operation.request.shape));
  for (const [name, schema] of Object.entries(mcpFields)) {
    assert.equal(schema, operation.request.shape[name], name);
    if (!restOnly.includes(name)) assert.equal(operation.restRequest.shape[name], schema, name);
  }
  assert.equal(`${operation.method} ${operation.path}`, `POST ${path}`);
});

test("legacy REST bodies still parse", () => {
  const update = { task_id: ["101", 102], ticket_number: null, priority: " High ", labels: null, sectionId: 0, assignee: ["7"], parent_task_id: null, assignee_ids: [8], client_version: "old" };
  const parsed = tasksUpdateOperation.restRequest.parse(update);
  assert.deepEqual([parsed.task_id, parsed.priority, parsed.assignee_ids, parsed.client_version], [[101, 102], 2, [8], "old"]);
  const comment = commentsCreateOperation.restRequest.parse({ task_id: "99", ticket_number: "", project_id: null, text: "Hi", mentions: [""], client_version: "old" });
  assert.deepEqual([comment.task_id, comment.ticket_number, comment.client_version], [99, undefined, "old"]);
});

test("the comment route answers in the registry shape and refuses a malformed id", async () => {
  const { post } = setup();
  for (const body of [{ kind: "done" }, { kind: "done", dry_run: true }]) assert.equal(commentsCreateOperation.response.safeParse((await post(body)).body).success, true);
  const refused = await post({ task_id: "abc" });
  assert.deepEqual([refused.status, refused.body.field], [400, "task_id"]);
});
