const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const pages = loadModule("src/lib/mcp/registry/pages.ts", {}, options);
const tools = loadModule("src/lib/mcp-server/validations/page.validation.ts", {}, options);

async function call(operation, { query = "", body }) {
  const calls = {};
  const record = (name, value) => async (args) => { calls[name] = args; return value; };
  const page = { id: 9, publicId: "page-nine", version: 2, projectId: 15, contentHtml: "<p>x</p>" };
  const route = loadModule(`src/lib/mcp/operations/pages/${operation}/operation.ts`, {
    "@/lib/mcp/auth": { validateMcpAuth: async () => ({ user: { id: 6 }, agentId: null }), checkMcpRateLimit: async () => null },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => assert.fail(error) },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({ error: null }) },
    "@/lib/mcp/tasks/resolveTask": { validateTaskIdentifier: () => ({ valid: true }), findTaskByIdentifier: async () => ({ id: 150, projectId: 15 }), taskIdentifierErrorResponse: () => null },
    "@/lib/prisma": { __esModule: true, default: { project: { findMany: async () => [{ id: 15 }] } } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/pages/standalonePagesEnabled": { standalonePagesEnabled: async () => true },
    "@/utils/controllers/pages/htmlToMarkdown": { htmlToMarkdownWithTables: () => "x" },
    "@/utils/controllers/pages/htmlCanvas": { decodeHtmlCanvas: () => null },
    "@/utils/controllers/pages/pageService": { PageArchivedError: class extends Error {}, getPage: async () => page, listPages: record("list", [page]), searchPages: record("search", [{ id: 9, contentText: "x".repeat(300) }]), restorePageVersion: record("restore", page) },
  });
  const method = body ? "POST" : "GET";
  const response = await route[method](new NextRequest(`http://localhost/api/mcp/pages?${query}`, { method, body: body && JSON.stringify(body) }));
  return { status: response.status, body: await response.json(), calls };
}

test("MCP page tools use the registry request schemas", () => {
  assert.equal(tools.getGetPageBaseSchema(), pages.pagesGetOperation.request);
  assert.equal(tools.SearchPagesInputSchema, pages.pagesSearchOperation.request);
  assert.equal(tools.getPageHistoryBaseSchema(), pages.pagesRestoreOperation.request);
  for (const [name, field] of Object.entries(tools.ListPagesInputSchema.shape)) assert.equal(field, pages.pagesListOperation.request.shape[name], name);
});

for (const [operation, input, name, expected] of [
  ["Get", { query: "id=9&format=html" }],
  ["List", { query: "project_id=15" }, "projectId", 15],
  ["List", { query: "task_id=0150&unknown=1" }, "taskId", 150],
  ["Search", { query: "q=%20roadmap%20" }, "query", "roadmap"],
  ["Restore", { body: { page_id: "9", version_id: 5 } }, "versionId", 5],
]) test(`pages ${operation} accepts ${JSON.stringify(input)}`, async () => {
  const { status, body, calls } = await call(operation.toLowerCase(), input);
  assert.equal(status, 200, JSON.stringify(body));
  if (name) assert.equal(calls[operation.toLowerCase()][name], expected);
  pages[`pages${operation}Operation`].response.parse(body);
});

for (const [operation, input, code, field, error, allowed_values] of [
  ["restore", { body: { id: 9 } }, "missing_field", "version_id", "version_id must be a positive integer"],
  ["restore", { body: { id: 9, version_id: "5" } }, "invalid_field", "version_id", "version_id must be a positive integer"],
  ["get", { query: "id=9&format=pdf" }, "invalid_field", "format", "Invalid format. Must be one of: markdown, html", ["markdown", "html"]],
  ["list", { query: "task_id=1.5" }, "invalid_field", "task_id", "task_id must be a positive integer"],
  ["list", { query: "ticket_number=%20" }, "invalid_field", "ticket_number", "ticket_number must be a non-empty string"],
  ["list", { query: "project_id=" }, "invalid_field", "project_id", "project_id must be a positive integer"],
  ["search", { query: "q=%20" }, "missing_field", "q", "Search query q is required"],
  ["search", { query: `q=${"x".repeat(201)}` }, "invalid_field", "q", "Search query must be 200 characters or less"],
]) test(`pages ${operation} keeps its refusal for ${JSON.stringify(input).slice(0, 60)}`, async () => {
  const { status, body } = await call(operation, input);
  assert.equal(status, 400);
  assert.deepEqual(body, { type: "about:blank", title: "Bad Request", status: 400, detail: error, success: false, error, code, field, ...(allowed_values && { allowed_values }) });
});
