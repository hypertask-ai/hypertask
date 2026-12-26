const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const views = loadModule("src/lib/mcp/registry/views.ts", {}, options);
const customFields = loadModule("src/lib/mcp/registry/custom-fields.ts", {}, options);
const viewValidation = loadModule("src/lib/mcp-server/validations/view.validation.ts", {}, options);
const fieldValidation = loadModule("src/lib/mcp-server/validations/custom-field.validation.ts", {}, options);
const viewId = "d706b192-9425-4ca0-99c9-3ebd88ddd16b";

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
        view: { count: async () => 0, findMany: record("findViews", []) },
      },
    },
    "@/utils/controllers/projects/getAllIncludes": { savedViewBoardAccessWhere: () => ({}), getProjectWhere: () => ({}) },
    "@/lib/mcp/views/services": { createView: record("createView", { id: viewId }), updateView: record("updateView", { id: viewId }) },
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({}) },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {},
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {},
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
    const response = await handlers[method](request, { params: Promise.resolve({ viewId }) });
    return { status: response.status, body: await response.json(), calls };
  };
}

test("MCP validations return the registry schemas themselves", () => {
  assert.equal(viewValidation.ListViewsInputSchema, views.viewsListOperation.request);
  assert.equal(viewValidation.GetViewInputSchema, views.viewsGetOperation.request);
  assert.equal(viewValidation.CreateViewInputSchema, views.viewsCreateOperation.request);
  assert.equal(viewValidation.getUpdateViewBaseSchema(), views.viewsUpdateOperation.requestFields);
  assert.equal(viewValidation.UpdateViewInputSchema, views.viewsUpdateOperation.request);
  assert.equal(viewValidation.DeleteViewInputSchema, views.viewsDeleteOperation.request);
  assert.equal(viewValidation.ApplyViewInputSchema, views.viewsApplyOperation.request);
  assert.equal(fieldValidation.ListCustomFieldsInputSchema, customFields.customFieldsListOperation.request);
  assert.equal(fieldValidation.getSetCustomFieldValueBaseSchema(), customFields.customFieldValueSetOperation.requestFields);
  assert.equal(fieldValidation.SetCustomFieldValueInputSchema, customFields.customFieldValueSetOperation.request);
});

test("REST and MCP share the same field schemas", () => {
  const { viewsListOperation, viewsCreateOperation, viewsUpdateOperation } = views;
  assert.equal(viewsListOperation.restRequest.shape.visibility, viewsListOperation.request.shape.visibility);
  for (const field of ["subtask_setting", "set_as_default"]) {
    assert.equal(viewsCreateOperation.restRequest.shape[field], viewsCreateOperation.request.shape[field], field);
  }
  for (const field of ["match", "label_match", "subtask_setting", "set_as_default"]) {
    assert.equal(viewsUpdateOperation.restRequest.shape[field], viewsUpdateOperation.requestFields.shape[field], field);
  }
  const { requestFields, restRequest } = customFields.customFieldValueSetOperation;
  assert.equal(restRequest.def.out.shape.value, requestFields.shape.value);
});

test("the REST view routes validate against the registry entry", async () => {
  const { viewsListOperation, viewsUpdateOperation } = views;
  const visibility = viewsListOperation.request.shape.visibility.unwrap().extract(["Private"]).optional();
  const match = viewsUpdateOperation.requestFields.shape.match.unwrap().extract(["ALL"]).optional();
  const narrowed = {
    "@/lib/mcp/registry/views": {
      ...views,
      viewsListOperation: { ...viewsListOperation, restRequest: viewsListOperation.restRequest.extend({ visibility }) },
      viewsUpdateOperation: { ...viewsUpdateOperation, restRequest: viewsUpdateOperation.restRequest.extend({ match }) },
    },
  };
  assert.equal((await route("view", narrowed)("GET", { query: "projectId=15&visibility=Public" })).status, 400);
  assert.equal((await route("view/[viewId]", narrowed)("PATCH", { body: { match: "ANY" } })).status, 400);
});

test("legacy view list queries keep their defaults and caps", async () => {
  const listed = await route("view")("GET", { query: "projectId=15&limit=500&offset=-3&sort_by=&sort_order=&unknown=1" });
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.deepEqual([listed.body.limit, listed.body.offset], [100, 0]);
  assert.deepEqual(listed.calls[0][1].orderBy, { lastUsedAt: "desc" });
  assert.deepEqual(views.viewsListOperation.response.parse(listed.body), listed.body);
});

for (const [query, field, message, allowed] of [
  ["projectId=", "project_id", "project_id must be a positive integer"],
  ["projectId=0", "project_id", "project_id must be a positive integer"],
  ["projectId=abc&visibility=Hidden", "project_id", "project_id must be a positive integer"],
  ["visibility=", "visibility", "visibility must be Public or Private", ["Public", "Private"]],
  ["sort_by=updatedAt", "sort_by", "sort_by must be one of title, createdAt, lastUsedAt", ["title", "createdAt", "lastUsedAt"]],
  ["sort_order=DESC", "sort_order", "sort_order must be asc or desc", ["asc", "desc"]],
]) {
  test(`view list refuses ${query} with the same body as before`, async () => {
    const { status, body } = await route("view")("GET", { query });
    assert.equal(status, 400);
    const code = allowed ? "invalid_value" : "invalid_type";
    assert.deepEqual(body, { success: false, error: "Validation error", message, details: { field, code, ...(allowed ? { allowed_values: allowed } : {}) } });
  });
}

test("legacy view create and update bodies still reach the service", async () => {
  const created = await route("view")("POST", {
    body: { projectId: "15", title: " Bugs ", board_empty_sections: "Hidden", visibility: "odd", unknown: 1 },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const [, input] = created.calls[0];
  assert.deepEqual(
    [input.projectId, input.title, input.board_empty_sections, input.visibility, input.setAsDefault],
    [15, "Bugs", "Hidden", "odd", false],
  );
  const updated = await route("view/[viewId]")("PATCH", { body: { title: 7, label_match: "HIDE", board_filters: {} } });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.calls[0][1].title, "7");
  assert.equal(updated.calls[0][1].filters.label_match, "HIDE");
  assert.equal((await route("view/[viewId]")("PATCH")).status, 200);
});

test("view writes refuse bad enum values with the same text", async () => {
  const refusal = (error) => ({ success: false, error });
  const subtask = refusal("subtask_setting must be None, Parent, Flattened, Card, or Flattened_Card");
  for (const [file, method, body, expected] of [
    ["view", "POST", { project_id: 15, subtask_setting: "odd" }, refusal("project_id and title are required")],
    ["view", "POST", { project_id: 15, title: "Bugs", subtask_setting: null }, subtask],
    ["view/[viewId]", "PATCH", { subtask_setting: "odd" }, subtask],
    ["view/[viewId]", "PATCH", { match: "HIDE" }, refusal("match must be 'ALL' or 'ANY'")],
    ["view/[viewId]", "PATCH", { label_match: null }, refusal("label_match must be 'ALL', 'ANY', or 'HIDE'")],
  ]) {
    const response = await route(file)(method, { body });
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, expected);
  }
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
