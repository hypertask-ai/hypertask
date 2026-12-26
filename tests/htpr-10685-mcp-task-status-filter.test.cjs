const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const { guardSoftDeleteRead } = loadModule("src/lib/db/softDeleteReads.ts");

function guardedTaskList() {
  const f = fixture();
  for (const row of [...f.tasks]) {
    f.tasks.push({ ...row, id: row.id + 1, status: "Archive" }, { ...row, id: row.id + 2, status: "Deleted" });
  }
  const reads = [];
  for (const operation of ["findMany", "count"]) {
    const read = f.prisma.task[operation];
    f.prisma.task[operation] = (args) => guardSoftDeleteRead({
      model: "Task",
      operation,
      args,
      query: async (guarded) => {
        reads.push({ operation, where: guarded.where });
        return read(guarded);
      },
    });
  }
  const { GET } = f.load("src/lib/mcp/operations/tasks/operation.ts");
  return async (query) => {
    reads.length = 0;
    const response = await GET(new NextRequest(`http://localhost/api/mcp/tasks?${query}`));
    return { status: response.status, body: await response.json(), reads: [...reads] };
  };
}

for (const [query, status, id] of [
  ["project_id=15&status=Deleted&sort_by=updatedAt&sort_order=asc", "Deleted", 152],
  ["project_id=15&status=Normal", "Normal", 150],
  ["project_id=15&status=Archive", "Archive", 151],
  ["project_id=15", "Normal", 150],
]) {
  test(`GET /api/mcp/tasks?${query} lists and counts only ${status} tasks`, async () => {
    const { status: code, body, reads } = await guardedTaskList()(query);
    assert.equal(code, 200);
    assert.deepEqual(body.tasks.map((task) => [task.id, task.status]), [[id, status]]);
    assert.equal(body.total, 1);
    assert.deepEqual(reads.map((read) => read.operation).sort(), ["count", "findMany"]);
    for (const { where } of reads) assert.deepEqual(where, { projectId: 15, status });
  });
}

test("status=Deleted stays inside the boards the caller can open", async () => {
  const list = guardedTaskList();
  const everywhere = await list("status=Deleted");
  assert.deepEqual(everywhere.body.tasks.map((task) => task.id), [152, 40602]);
  assert.equal(everywhere.body.total, 2);
  const denied = await list("project_id=2128&status=Deleted");
  assert.equal(denied.status, 403);
  assert.deepEqual(denied.reads, []);
});
