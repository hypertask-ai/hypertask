const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const customFields = loadModule("src/lib/mcp/registry/custom-fields.ts", {}, options);
const fieldValidation = loadModule("src/lib/mcp-server/validations/custom-field.validation.ts", {}, options);

function route(file, stubs = {}) {
  const calls = [];
  const record = (name, result) => async (...args) => {
    calls.push([name, ...args]);
    return result;
  };
  const handlers = loadModule(`src/lib/mcp/operations/${file}/operation.ts`, {
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash() {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 985 } }),
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }),
    },
    "@/lib/prisma": {
      default: {
        project: { findFirst: async () => ({ id: 15 }) },
        task: { findUnique: async () => ({ id: 5118, projectId: 15, status: "Normal" }) },
      },
    },
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({}) },
    "@/utils/controllers/customFields": {
      CustomFieldValidationError: class extends Error {},
      createCustomField: record("createField", { id: "ice", name: "ICE", type: "Number" }),
      getCustomFieldsForProject: record("listFields", []),
      getCustomFieldForProjectById: record("fieldById", { id: "ice", name: "ICE", type: "Number" }),
      getCustomFieldForProjectByName: record("fieldByName", { id: "ice", name: "ICE", type: "Number" }),
      upsertCustomFieldValue: record("saveValue", { id: "value" }),
    },
    ...stubs,
  });
  return async (method, { query = "", body } = {}) => {
    const request = new NextRequest(`http://localhost/api/mcp/${file}?${query}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const response = await handlers[method](request);
    return { status: response.status, body: await response.json(), calls };
  };
}

test("MCP custom field validations return the registry schemas themselves", () => {
  assert.equal(fieldValidation.ListCustomFieldsInputSchema, customFields.customFieldsListOperation.request);
  assert.equal(fieldValidation.getSetCustomFieldValueBaseSchema(), customFields.customFieldValueSetOperation.requestFields);
  assert.equal(fieldValidation.SetCustomFieldValueInputSchema, customFields.customFieldValueSetOperation.request);
});

test("REST and MCP custom field value share the same field schema", () => {
  const { requestFields, restRequest } = customFields.customFieldValueSetOperation;
  assert.equal(restRequest.def.out.shape.value, requestFields.shape.value);
});

test("legacy custom field requests still parse", async () => {
  const listed = await route("custom-fields")("GET", { query: "project_id=%2015%20" });
  assert.deepEqual([listed.status, listed.body], [200, { success: true, projectId: 15, customFields: [] }]);
  const options = [{ id: " a ", label: " A " }];
  const created = await route("custom-fields")("POST", { body: { project_id: 15, name: " ICE ", options, unknown: 1 } });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.deepEqual(created.calls[0], ["createField", 15, " ICE ", "Number", options]);
  const byName = await route("custom-fields/value")("POST", { body: { task_id: 5118, field_id: " ", field_name: " ICE ", value: 21 } });
  assert.equal(byName.status, 200, JSON.stringify(byName.body));
  assert.deepEqual(byName.calls, [["fieldByName", 15, "ICE"], ["saveValue", "ice", 5118, "21"]]);
  assert.deepEqual(customFields.customFieldValueSetOperation.response.parse(byName.body), byName.body);
});

for (const [file, body, field, code, error] of [
  ["custom-fields", {}, "project_id", "missing_field", "project_id must be a positive integer"],
  ["custom-fields", { project_id: "15", name: "ICE" }, "project_id", "invalid_type", "project_id must be a positive integer"],
  ["custom-fields", { project_id: 15 }, "name", "missing_field", "name is required and must be a non-empty string"],
  ["custom-fields", { project_id: 15, name: " " }, "name", "invalid_type", "name is required and must be a non-empty string"],
  ["custom-fields", { project_id: 15, name: "ICE", type: "Checkbox" }, "type", "invalid_value", "type must be one of: Number, Text, Select, Date"],
  ["custom-fields", { project_id: 15, name: "ICE", options: [{ id: "a" }] }, "options", "invalid_type", "options must be an array of objects with non-empty id and label strings"],
  ["custom-fields/value", { task_id: "5118", field_id: "ice", value: 1 }, "task_id", "invalid_type", "task_id must be a positive integer"],
  ["custom-fields/value", { task_id: 5118 }, "field_id", "invalid_field_combination", "Provide exactly one of field_id or field_name"],
  ["custom-fields/value", { task_id: 5118, field_id: "ice" }, "value", "missing_field", "value is required"],
  ["custom-fields/value", { task_id: 5118, field_id: "ice", value: true }, "value", "invalid_type", "value must be a string, finite number, or null"],
]) {
  test(`POST ${file} refuses ${JSON.stringify(body)} with the same body as before`, async () => {
    const response = await route(file)("POST", { body });
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, { success: false, error, details: { field, code } });
    assert.deepEqual(response.calls, []);
  });
}

for (const [query, code] of [["", "missing_field"], ["project_id=", "invalid_format"], ["project_id=0", "invalid_format"], ["project_id=1.5", "invalid_format"]]) {
  test(`GET custom-fields?${query} is a ${code} refusal`, async () => {
    const { status, body } = await route("custom-fields")("GET", { query });
    assert.equal(status, 400);
    assert.deepEqual(body, { success: false, error: "project_id must be a positive integer", details: { field: "project_id", code } });
  });
}
