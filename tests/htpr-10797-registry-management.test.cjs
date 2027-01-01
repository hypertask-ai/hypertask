const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const registry = loadModule("src/lib/mcp/registry/management.ts", {}, options);
const tools = loadModule("src/lib/mcp-server/validations/project.validation.ts", {}, options);
const SECTION = { id: 7, section_title: "Bugs", projectId: 15, visibility: true, deleted: false, ranking: "A1", isDone: null };

async function call(resource, method, { projectId = "15", query = "", body, stubs } = {}) {
  const [writes, reads] = [[], []];
  const operation = loadModule(`src/lib/mcp/operations/projects/[projectId]/${resource}/operation.ts`, {
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => Response.json({}, { status: 401 }) },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/agents/scopes": { requireRole: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => { throw error; } },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }),
    },
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({}) },
    "@/lib/mcp/sections/services": { createSection: async ({ title, afterSectionId }) => { writes.push({ title, afterSectionId }); return { success: true, section: { ...SECTION, section_title: title } }; } },
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      section: { findMany: async ({ where }) => { reads.push(where); return [SECTION]; } },
      task: { count: async () => 0, groupBy: async () => [] },
      label: { findMany: async () => [{ id: "bug", value: "Bug" }], findFirst: async () => null, create: async ({ data }) => { writes.push(data); return { id: "new", ...data }; } },
    } },
    ...stubs,
  });
  const request = new NextRequest(`http://localhost/api/mcp/projects/${projectId}/${resource}?${query}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const response = await operation[method](request, { params: Promise.resolve({ projectId }) });
  return { status: response.status, body: await response.json(), writes, reads };
}

test("MCP tools use the registry label and section schemas", () => {
  assert.equal(tools.ListLabelsInputSchema, registry.labelsListOperation.request);
  assert.equal(tools.CreateLabelInputSchema, registry.labelsCreateOperation.request);
  assert.equal(tools.getListSectionsBaseSchema(), registry.sectionsListOperation.request);
  assert.equal(tools.CreateSectionInputSchema, registry.sectionsCreateOperation.request);
  const { title, after_section_id } = tools.getSectionCrudBaseSchema().shape;
  assert.equal(title.def.innerType, registry.sectionsCreateOperation.request.shape.title);
  assert.equal(after_section_id.def.innerType, registry.sectionsCreateOperation.request.shape.after_section_id.def.innerType);
});

test("REST create handlers read the registry", async () => {
  for (const [resource, key, field] of [["labels", "labelsCreateOperation", "name"], ["sections", "sectionsCreateOperation", "title"]]) {
    const operation = registry[key];
    assert.equal(operation.restRequest.shape[field].def.out, operation.request.shape[field]);
    const never = operation.request.shape[field].refine(() => false, "swapped");
    const swapped = { ...operation, restRequest: operation.restRequest.extend({ [field]: never }) };
    const stubs = { "@/lib/mcp/registry/management": { ...registry, [key]: swapped } };
    assert.equal((await call(resource, "POST", { body: { [field]: "Bugs" }, stubs })).status, 400, resource);
  }
});

test("label and section requests keep working as before", async () => {
  const labels = await call("labels", "GET");
  assert.deepEqual([labels.status, labels.body], [200, { success: true, projectId: 15, labels: [{ id: "bug", name: "Bug" }], nextCursor: null }]);
  assert.deepEqual(registry.labelsListOperation.response.parse(labels.body), labels.body);

  const label = await call("labels", "POST", { body: { name: ` ${"x".repeat(100)} `, unknown: 1 } });
  assert.equal(label.status, 201);
  assert.deepEqual(label.writes, [{ value: "x".repeat(100), projectId: 15 }]);
  assert.deepEqual(registry.labelsCreateOperation.response.parse(label.body), label.body);

  for (const [query, visibility] of [["", true], ["include_hidden=false", true], ["include_hidden=true", undefined]]) {
    const sections = await call("sections", "GET", { query });
    assert.equal(sections.status, 200);
    assert.equal(sections.reads[0].visibility, visibility, query);
    assert.deepEqual(registry.sectionsListOperation.response.parse(sections.body), sections.body);
  }
  for (const [after, afterSectionId] of [[undefined, undefined], [null, undefined], [12, 12], ["12", 12], [12.7, 12]]) {
    const section = await call("sections", "POST", { body: { title: " Bugs ", after_section_id: after } });
    assert.equal(section.status, 200);
    assert.deepEqual(section.writes, [{ title: "Bugs", afterSectionId }]);
    assert.deepEqual(registry.sectionsCreateOperation.response.parse(section.body), section.body);
  }
});

test("label and section refusals keep their status and body", async () => {
  for (const [body, error, code] of [
    [{}, "name is required and must be a non-empty string", "missing_field"],
    [{ name: "" }, "name is required and must be a non-empty string", "missing_field"],
    [{ name: 5 }, "name is required and must be a non-empty string", "missing_field"],
    [{ name: "  " }, "name must not be empty", "invalid_value"],
    [{ name: "x".repeat(101) }, "name must not exceed 100 characters", "max_length_exceeded"],
  ]) {
    const refused = await call("labels", "POST", { body });
    assert.deepEqual([refused.status, refused.body, refused.writes], [400, { success: false, error, details: { field: "name", code } }, []]);
  }
  for (const [body, message, field, code] of [
    [null, "Missing required field: title", "title", "missing"],
    [[], "Missing required field: title", "title", "missing"],
    [{ title: " ", after_section_id: 0 }, "Missing required field: title", "title", "missing"],
    [{ title: 5 }, "Missing required field: title", "title", "missing"],
    [{ title: "x".repeat(201) }, "title must be between 1 and 200 characters", "title", "invalid_length"],
    [{ title: "Bugs", after_section_id: "abc" }, "after_section_id must be a positive integer", "after_section_id", "invalid_type"],
    [{ title: "Bugs", after_section_id: 0 }, "after_section_id must be a positive integer", "after_section_id", "invalid_type"],
  ]) {
    const refused = await call("sections", "POST", { body });
    assert.deepEqual([refused.status, refused.body, refused.writes], [400, { success: false, error: "Validation error", message, details: { field, code } }, []]);
  }
  const badProject = await call("labels", "GET", { projectId: "0" });
  assert.deepEqual([badProject.status, badProject.body.error], [400, "project_id must be a positive integer"]);
});
