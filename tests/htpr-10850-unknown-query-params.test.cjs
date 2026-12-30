const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { fixture } = require("./helpers/agent-board-scope.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");
const spec = require("../src/generated/openapi.json");

const options = { cache: new Map() };
const routes = {
  "/api/mcp/tasks": "src/lib/mcp/operations/tasks/operation.ts",
  "/api/mcp/time/report": "src/lib/mcp/operations/time/report/operation.ts",
};

async function call(path, query) {
  const f = fixture();
  const reads = [];
  for (const operation of ["findMany", "count"]) {
    const read = f.prisma.task[operation];
    f.prisma.task[operation] = async (args) => (reads.push(operation), read(args));
  }
  const { GET } = f.load(routes[path], {
    "@/lib/timeTracking": { listReport: async (_userId, filters) => (reads.push(filters), []) },
  });
  const response = await GET(new NextRequest(`http://localhost${path}?${query}`));
  return { response, body: await response.json(), reads };
}

for (const [path, query, field, suggestion] of [
  ["/api/mcp/tasks", "ticket=HTPR-99999999", "ticket", "ticket_number"],
  ["/api/mcp/tasks", "project_id=15&stauts=Archive", "stauts", "status"],
  ["/api/mcp/tasks", "filter.asignee=me", "filter.asignee", "filter.assignee"],
  ["/api/mcp/time/report", "project_id=abc", "project_id", "board"],
  ["/api/mcp/time/report", "board=15&usr=me", "usr", "user"],
]) {
  test(`GET ${path}?${query} answers 400 and suggests ${suggestion} before any read`, async () => {
    const { response, body, reads } = await call(path, query);
    const detail = `Unknown query parameter "${field}". Did you mean "${suggestion}"?`;
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("Content-Type"), "application/problem+json");
    assert.deepEqual(body, {
      success: false, error: detail, code: "unknown_query_parameter", field,
      type: "about:blank", title: "Bad Request", status: 400, detail, instance: path,
    });
    assert.deepEqual(reads, []);
  });
}

test("a parameter with no close match lists the valid ones", async () => {
  for (const field of ["zzzzzzzz", "constructor"]) {
    const { response, body } = await call("/api/mcp/time/report", `${field}=1`);
    assert.equal(response.status, 400);
    assert.equal(body.detail, `Unknown query parameter "${field}". Use one of: board, task, user, from, to, running, team.`);
  }
});

test("valid queries still reach the data on both routes", async () => {
  for (const query of ["", "projectId=15", "boardId=15&sort=updatedAt:desc&fields=id", "project=15&filter.status=open", "task_id=150&fields=id"]) {
    const { response, body, reads } = await call("/api/mcp/tasks", query);
    assert.equal(response.status, 200, `${query} ${JSON.stringify(body)}`);
    assert.ok(body.tasks.some((task) => task.id === 150), query);
    assert.ok(reads.length > 0, query);
  }
  const report = await call("/api/mcp/time/report", "board=15&user=me&from=2026-12-01&to=2026-12-02&running=1&team=0b7e6a52-3c1d-4f7a-9a51-6f0f3f1c2d4e");
  assert.equal(report.response.status, 200);
  assert.equal(report.reads.length, 1);
  assert.equal(report.reads[0].boardId, 15);
});

test("every documented parameter and dotted filter stays accepted", async () => {
  const { LIST_FILTER_KEYS } = loadModule("src/lib/mcp/listQuery.ts", {}, options);
  const documented = (path) => spec.paths[path].get.parameters.map(({ name }) => name);
  const taskParams = [...documented("/api/mcp/tasks"), ...LIST_FILTER_KEYS.map((key) => `filter.${key}`)];
  for (const [path, names] of [
    ["/api/mcp/tasks", taskParams],
    ["/api/mcp/time/report", documented("/api/mcp/time/report")],
  ]) {
    for (const name of names) {
      const { response, body } = await call(path, `${encodeURIComponent(name)}=1`);
      assert.notEqual(body.code, "unknown_query_parameter", `${path}?${name} -> ${response.status} ${JSON.stringify(body)}`);
    }
  }
});
