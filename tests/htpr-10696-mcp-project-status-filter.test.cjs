const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const { guardSoftDeleteRead } = loadModule("src/lib/db/softDeleteReads.ts");

function guardedProjectList({ includeDeleted = true } = {}) {
  const f = fixture();
  for (const row of [...f.projects]) {
    f.projects.push({ ...row, id: row.id + 1, status: "Archive" });
    if (includeDeleted) {
      f.projects.push({ ...row, id: row.id + 2, status: "Deleted" });
    }
  }
  const reads = [];
  for (const operation of ["findMany", "count"]) {
    const read = f.prisma.project[operation];
    f.prisma.project[operation] = (args) => guardSoftDeleteRead({
      model: "Project",
      operation,
      args,
      query: async (guarded) => {
        reads.push({ operation, where: guarded.where });
        return read(guarded);
      },
    });
  }
  const { GET } = f.load("src/lib/mcp/operations/projects/operation.ts");
  return async (query) => {
    const response = await GET(new NextRequest(`http://localhost/api/mcp/projects?${query}`));
    return { status: response.status, body: await response.json(), reads };
  };
}

const deletedFilter = `filter=${encodeURIComponent(JSON.stringify({ status: "Deleted" }))}`;

for (const [query, status, ids] of [
  ["status=Deleted", "Deleted", [17, 4062]],
  [deletedFilter, "Deleted", [17, 4062]],
  ["status=Normal", "Normal", [15, 4060]],
  ["status=Archive", "Archive", [16, 4061]],
  ["", "Normal", [15, 4060]],
]) {
  test(`GET /api/mcp/projects?${query} lists and counts only ${status} boards the caller can open`, async () => {
    const { status: code, body, reads } = await guardedProjectList()(query);
    assert.equal(code, 200);
    assert.deepEqual(body.projects.map((project) => [project.id, project.status]), ids.map((id) => [id, status]));
    assert.equal(body.total, ids.length);
    assert.deepEqual(reads.map((read) => read.operation).sort(), ["count", "findMany"]);
    for (const { where } of reads) {
      assert.equal(where.status, status);
      assert.equal("anyStatus" in where, false);
    }
  });
}

test("GET /api/mcp/projects?status=Deleted returns empty list when no deleted boards exist", async () => {
  const { status: code, body } = await guardedProjectList({ includeDeleted: false })("status=Deleted");
  assert.equal(code, 200);
  assert.deepEqual(body.projects, []);
  assert.equal(body.total, 0);
});
