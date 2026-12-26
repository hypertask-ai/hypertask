const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const opt = { cache: new Map() };
const cf = loadModule("src/lib/mcp/registry/custom-fields.ts", {}, opt);
const fv = loadModule("src/lib/mcp-server/validations/custom-field.validation.ts", {}, opt);

function route(file) {
  const calls = [];
  const rec = (n, r) => async (...a) => (calls.push([n, ...a]), r);
  const h = loadModule(`src/lib/mcp/operations/${file}/operation.ts`, {
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash() {} },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (fn) => fn, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ({ user: { id: 985 } }), readMcpRouteJsonBody: async (r) => ({ ok: true, body: await r.json() }) },
    "@/lib/prisma": { default: { project: { findFirst: async () => ({ id: 15 }) }, task: { findUnique: async () => ({ id: 5118, projectId: 15, status: "Normal" }) } } },
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({}) },
    "@/utils/controllers/customFields": { CustomFieldValidationError: class extends Error {}, createCustomField: rec("createField", { id: "ice", name: "ICE", type: "Number" }), getCustomFieldsForProject: rec("listFields", []), getCustomFieldForProjectById: rec("fieldById", { id: "ice", name: "ICE", type: "Number" }), getCustomFieldForProjectByName: rec("fieldByName", { id: "ice", name: "ICE", type: "Number" }), upsertCustomFieldValue: rec("saveValue", { id: "value" }) },
  });
  return async (method, { query = "", body } = {}) => {
    const res = await h[method](new NextRequest(`http://localhost/api/mcp/${file}?${query}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    return { status: res.status, body: await res.json(), calls };
  };
}

test("custom fields REST and MCP share schemas and preserve legacy behavior", async () => {
  assert.equal(fv.ListCustomFieldsInputSchema, cf.customFieldsListOperation.request);
  assert.equal(fv.getSetCustomFieldValueBaseSchema(), cf.customFieldValueSetOperation.requestFields);
  assert.equal(fv.SetCustomFieldValueInputSchema, cf.customFieldValueSetOperation.request);
  assert.equal(cf.customFieldValueSetOperation.restRequest.def.out.shape.value, cf.customFieldValueSetOperation.requestFields.shape.value);
  const listed = await route("custom-fields")("GET", { query: "project_id=%2015%20" });
  assert.deepEqual([listed.status, listed.body], [200, { success: true, projectId: 15, customFields: [] }]);
  const opts = [{ id: " a ", label: " A " }];
  const created = await route("custom-fields")("POST", { body: { project_id: 15, name: " ICE ", options: opts, unknown: 1 } });
  assert.equal(created.status, 200);
  assert.deepEqual(created.calls[0], ["createField", 15, " ICE ", "Number", opts]);
  const byName = await route("custom-fields/value")("POST", { body: { task_id: 5118, field_id: " ", field_name: " ICE ", value: 21 } });
  assert.equal(byName.status, 200);
  assert.deepEqual(byName.calls, [["fieldByName", 15, "ICE"], ["saveValue", "ice", 5118, "21"]]);
  assert.deepEqual(cf.customFieldValueSetOperation.response.parse(byName.body), byName.body);
  for (const [f, body, field, code, error] of [
    ["custom-fields", {}, "project_id", "missing_field", "project_id must be a positive integer"],
    ["custom-fields", { project_id: "15", name: "ICE" }, "project_id", "invalid_type", "project_id must be a positive integer"],
    ["custom-fields", { project_id: 15 }, "name", "missing_field", "name is required and must be a non-empty string"],
    ["custom-fields", { project_id: 15, name: "ICE", type: "Checkbox" }, "type", "invalid_value", "type must be one of: Number, Text, Select, Date"],
    ["custom-fields/value", { task_id: 5118 }, "field_id", "invalid_field_combination", "Provide exactly one of field_id or field_name"],
    ["custom-fields/value", { task_id: 5118, field_id: "ice" }, "value", "missing_field", "value is required"],
    ["custom-fields/value", { task_id: 5118, field_id: "ice", value: true }, "value", "invalid_type", "value must be a string, finite number, or null"],
  ]) {
    const r = await route(f)("POST", { body });
    assert.deepEqual([r.status, r.body, r.calls], [400, { success: false, error, details: { field, code } }, []]);
  }
  for (const [q, code] of [["", "missing_field"], ["project_id=0", "invalid_format"]]) {
    const r = await route("custom-fields")("GET", { query: q });
    assert.deepEqual([r.status, r.body.details.code], [400, code]);
  }
});
