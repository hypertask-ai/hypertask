const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const { tasksListOperation } = loadModule("src/lib/mcp/registry/tasks-list.ts", {}, options);
const { projectsListOperation } = loadModule("src/lib/mcp/registry/projects-list.ts", {}, options);
const { ListTasksInputSchema } = loadModule("src/lib/mcp-server/validations/task.validation.ts", {}, options);
const { ListProjectsInputSchema } = loadModule("src/lib/mcp-server/validations/project.validation.ts", {}, options);
const { guardSoftDeleteRead } = loadModule("src/lib/db/softDeleteReads.ts");

async function list(resource, query, stubs) {
  const f = fixture();
  for (const row of [...f[resource]]) {
    f[resource].push({ ...row, id: row.id + 1, status: "Archive" }, { ...row, id: row.id + 2, status: "Deleted" });
  }
  const [key, model] = resource === "tasks" ? ["task", "Task"] : ["project", "Project"];
  for (const operation of ["findMany", "count"]) {
    const read = f.prisma[key][operation];
    f.prisma[key][operation] = (args) => guardSoftDeleteRead({ model, operation, args, query: read });
  }
  const { GET } = f.load(`src/lib/mcp/operations/${resource}/operation.ts`, stubs);
  const response = await GET(new NextRequest(`http://localhost/api/mcp/${resource}?${query}`));
  return { status: response.status, body: await response.json() };
}

test("MCP tools and REST routes read the same registry definitions", async () => {
  assert.equal(ListTasksInputSchema, tasksListOperation.request);
  assert.equal(ListProjectsInputSchema, projectsListOperation.request);
  const tasks = { "@/lib/mcp/registry/tasks-list": { tasksListOperation: { ...tasksListOperation, statuses: ["Normal"] } } };
  assert.equal((await list("tasks", "project_id=15&status=Archive", tasks)).status, 400);
  const sortField = projectsListOperation.sortField.extract(["title"]);
  const projects = { "@/lib/mcp/registry/projects-list": { projectsListOperation: { ...projectsListOperation, sortField } } };
  assert.equal((await list("projects", "sort_by=createdAt", projects)).status, 400);
  assert.equal((await list("projects", "limit=nope")).status, 400);
});

const deletedFilter = `filter=${encodeURIComponent(JSON.stringify({ status: "Deleted" }))}`;
for (const [resource, query, ids, limit = 50] of [
  ["tasks", "project_id=15&status=Deleted", [152]],
  ["tasks", `project=15&${deletedFilter}`, [152]],
  ["tasks", "projectId=15&status=archived&limit=500", [151], 100],
  ["tasks", "boardId=15&search=&has_due_date=&created_by=&sort_by=", [150]],
  ["tasks", "project_id=15&updated_since=2020-01-01&search=Task&search=absent", [150]],
  ["tasks", "project_id=15&created_by=7", []],
  ["projects", "status=Deleted&limit=500", [17, 4062], 100],
  ["projects", `${deletedFilter}&fields=id`, [17, 4062]],
  ["projects", "status=open&limit=&unknown=1", [15, 4060]],
]) {
  test(`legacy GET /api/mcp/${resource}?${query} returns the same rows`, async () => {
    const { status, body } = await list(resource, query);
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body[resource].map((row) => row.id), ids);
    assert.deepEqual([body.total, body.limit], [ids.length, limit]);
    const { response } = resource === "tasks" ? tasksListOperation : projectsListOperation;
    assert.deepEqual(response.parse(body), body);
  });
}
