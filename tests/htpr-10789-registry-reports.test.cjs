const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const registry = loadModule("src/lib/mcp/registry/reports.ts", {}, options);
const { getReportCrudBaseSchema } = loadModule("src/lib/mcp-server/validations/report.validation.ts", {}, options);
const row = { id: 3, projectId: 15, slug: "weekly", title: "Weekly", description: null, bodyHtml: "<p>x</p>", createdAt: new Date(0), updatedAt: new Date(0) };

async function call(name, method, { query = "", body } = {}) {
  const route = loadModule(`src/lib/mcp/operations/reports/${name}/operation.ts`, {
    "@/lib/mcp/auth": { validateMcpAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }), checkMcpRateLimit: async () => null },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/lib/mcp/tasks/services": {},
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => assert.fail(error) },
    "@/utils/controllers/reports/reportService": { listReports: async () => [row], getReport: async () => row, deleteReport: async () => row, getReportUrl: () => "/report/15/weekly", ReportValidationError: class extends Error {} },
  });
  const response = await route[method](new NextRequest(`http://localhost/api/mcp/reports/${name}?${query}`, { method, body: body && JSON.stringify(body) }));
  return { status: response.status, body: await response.json() };
}

test("every report operation exposes the schema its MCP tool publishes", () => {
  for (const name of ["List", "Get", "Velocity", "StatusUpdate", "Delete"]) assert.equal(registry[`reports${name}Operation`].request, getReportCrudBaseSchema(), name);
});

for (const [name, method, operation, input, refusals] of [
  ["list", "GET", registry.reportsListOperation, { query: "project_id=15" }, [[{}, "missing_field", "project_id"], [{ query: "project_id=1.5" }, "invalid_field", "project_id"]]],
  ["get", "GET", registry.reportsGetOperation, { query: "project_id=15&slug=weekly" }, [[{ query: "project_id=15" }, "missing_field", "slug"], [{ query: "project_id=15&slug=" }, "invalid_field", "slug"]]],
  ["delete", "POST", registry.reportsDeleteOperation, { body: { project_id: 15, slug: "weekly" } }, [[{ body: { project_id: 15 } }, "missing_field", "slug"], [{ body: { project_id: "15", slug: "weekly" } }, "invalid_field", "project_id"]]],
]) {
  test(`reports/${name} answers in the registry shape and keeps its refusals`, async () => {
    const { status, body } = await call(name, method, input);
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(operation.response.parse(body), body);
    for (const [bad, code, field] of refusals) {
      const refused = await call(name, method, bad);
      assert.deepEqual([refused.status, refused.body.code, refused.body.field], [400, code, field]);
    }
  });
}
