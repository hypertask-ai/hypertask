const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("trash read uses slim task and user projections and keeps deleted status filtering", async () => {
  const calls = {};
  const prisma = {
    project: {
      findFirst: async (args) => {
        calls.findFirst = args;
        return {
          id: 17,
          status: "Normal",
          tasks: [
            { id: 101, status: "Deleted", title: "Deleted task", user: { id: 3, displayName: "Owner", email: "owner@example.test" } },
            { id: 102, status: "Normal", title: "Live task", user: { id: 3, displayName: "Owner", email: "owner@example.test" } },
          ],
        };
      },
    },
  };
  const { default: getTrashByProjectId } = loadModule("src/utils/controllers/trash/getByProjectId.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/db/softDeleteReads": { anyStatus: { anyStatus: true } },
    "@/lib/parsePositiveInt": { parsePositiveInt: (value) => Number.isInteger(value) && value > 0 },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  });

  const result = await getTrashByProjectId({ projectId: 17, userId: 42 });

  assert.deepEqual(calls.findFirst.include.tasks.select, {
    id: true,
    title: true,
    ticketNumber: true,
    dueDate: true,
    permanentlyDeleteAt: true,
    deletedAt: true,
    status: true,
    projectId: true,
    priority: true,
    estimate: true,
    user: {
      select: {
        id: true,
        displayName: true,
        email: true,
      },
    },
  });
  assert.equal(calls.findFirst.include.tasks.include, undefined);
  assert.deepEqual(Object.keys(calls.findFirst.include.tasks.select.user.select), ["id", "displayName", "email"]);
  assert.equal(calls.findFirst.include.tasks.select.description, undefined);
  assert.equal(calls.findFirst.include.tasks.select.descriptionHtml, undefined);
  assert.equal(calls.findFirst.include.tasks.select.savedContent, undefined);
  assert.equal(calls.findFirst.include.tasks.select.user.select.password, undefined);
  assert.equal(calls.findFirst.include.tasks.select.user.select.emailVerified, undefined);
  assert.deepEqual(result.tasks.map((task) => task.id), [101]);
});

test("task templates GET overlaps project access with template and section reads", async () => {
  const started = [];
  const gates = { project: deferred(), templates: deferred(), sections: deferred() };
  const prisma = {
    project: {
      findFirst: async () => {
        started.push("project");
        return gates.project.promise;
      },
    },
    taskTemplate: {
      findMany: async () => {
        started.push("templates");
        return gates.templates.promise;
      },
    },
    section: {
      findMany: async () => {
        started.push("sections");
        return gates.sections.promise;
      },
    },
    label: {
      findMany: async () => [{ id: "label-1", value: "Bug", projectId: 15 }],
    },
  };
  const route = loadModule("src/app/api/task-templates/route.ts", {
    "next/server": {
      NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) },
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 42 }) },
    "@/lib/flags": stubFlags({}),
    "@/lib/flags/keys": { HTPR_7472_TASK_TEMPLATES_FLAG: "htpr-7472-task-templates" },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": {
      getProjectWhere: () => ({}),
      taskWriteAccessWhere: () => ({}),
    },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (value) => value },
    "@/lib/taskTemplatePrefill": {
      findTaskTemplateTargetSection: (sections) => sections[0] ?? null,
      taskTemplateSectionWhere: (projectId) => ({ projectId }),
    },
    "@/lib/api/bodySchemas": {},
  });

  const pending = route.GET({
    headers: new Headers(),
    nextUrl: { searchParams: new URLSearchParams("projectId=15") },
  });
  await settle();
  assert.deepEqual([...started].sort(), ["project", "sections", "templates"]);

  gates.project.resolve({ id: 15, uniqueIdentifier: "ht" });
  gates.templates.resolve([
    {
      id: 7,
      name: "Bug",
      title: "[BUG] {problem}",
      descriptionHtml: "<p>Steps</p>",
      priorityIndex: 1,
      estimateIndex: 2,
      labelIds: ["label-1"],
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    },
  ]);
  gates.sections.resolve([{ id: 3, section_title: "Todo", isDone: false }]);

  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.templates.length, 1);
  assert.deepEqual(response.body.labels, [{ id: "label-1", value: "Bug", projectId: 15 }]);
  assert.deepEqual(response.body.targetSection, { id: 3, section_title: "Todo" });
});

test("task templates GET returns 404 without reading labels when the project is missing", async () => {
  let labelReads = 0;
  const started = [];
  const projectGate = deferred();
  const prisma = {
    project: {
      findFirst: async () => {
        started.push("project");
        return projectGate.promise;
      },
    },
    taskTemplate: {
      findMany: async () => {
        started.push("templates");
        return [];
      },
    },
    section: {
      findMany: async () => {
        started.push("sections");
        return [];
      },
    },
    label: {
      findMany: async () => {
        labelReads += 1;
        return [];
      },
    },
  };
  const route = loadModule("src/app/api/task-templates/route.ts", {
    "next/server": {
      NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) },
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 42 }) },
    "@/lib/flags": stubFlags({}),
    "@/lib/flags/keys": { HTPR_7472_TASK_TEMPLATES_FLAG: "htpr-7472-task-templates" },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": {
      getProjectWhere: () => ({}),
      taskWriteAccessWhere: () => ({}),
    },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (value) => value },
    "@/lib/taskTemplatePrefill": {
      findTaskTemplateTargetSection: (sections) => sections[0] ?? null,
      taskTemplateSectionWhere: (projectId) => ({ projectId }),
    },
    "@/lib/api/bodySchemas": {},
  });

  const pending = route.GET({
    headers: new Headers(),
    nextUrl: { searchParams: new URLSearchParams("projectId=15") },
  });
  await settle();
  assert.deepEqual([...started].sort(), ["project", "sections", "templates"]);
  projectGate.resolve(null);

  const response = await pending;
  assert.equal(response.status, 404);
  assert.deepEqual(response.body, { success: false, error: "Board not found or access denied" });
  assert.equal(labelReads, 0);
});

function customFieldsRoute(access, fields) {
  return loadModule("src/lib/mcp/operations/custom-fields/operation.ts", {
    "next/server": {
      NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) },
    },
    "@prisma/client": { CustomFieldType: {} },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({
        user: { id: 6, email: "person@example.test" },
        agentId: null,
        teamScope: null,
      }),
    },
    "@/lib/mcp/tasks/services": { validateProjectAccess: access },
    "@/utils/controllers/customFields": {
      CustomFieldValidationError: class extends Error {},
      createCustomField: async () => ({ id: "cf-new", name: "Size" }),
      getCustomFieldsForProject: fields,
    },
  });
}

const mcpRequest = () => ({ nextUrl: { searchParams: new URLSearchParams("project_id=15") } });

test("custom fields GET overlaps project validation with field loading", async () => {
  const started = [];
  const accessGate = deferred();
  const fieldsGate = deferred();
  const route = customFieldsRoute(
    async () => {
      started.push("access");
      return accessGate.promise;
    },
    async () => {
      started.push("fields");
      return fieldsGate.promise;
    }
  );

  const pending = route.GET(mcpRequest());
  await settle();
  assert.deepEqual([...started].sort(), ["access", "fields"]);

  accessGate.resolve({ error: null });
  fieldsGate.resolve([
    { id: "cf-1", name: "Size", type: "Text", options: [], projectId: 15 },
  ]);

  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    success: true,
    projectId: 15,
    customFields: [{ id: "cf-1", name: "Size", type: "Text", options: [], projectId: 15 }],
  });
});

test("custom fields GET returns access error status without returning fields", async () => {
  const started = [];
  const accessGate = deferred();
  const fieldsGate = deferred();
  const route = customFieldsRoute(
    async () => {
      started.push("access");
      return accessGate.promise;
    },
    async () => {
      started.push("fields");
      return fieldsGate.promise;
    }
  );

  const pending = route.GET(mcpRequest());
  await settle();
  assert.deepEqual([...started].sort(), ["access", "fields"]);

  accessGate.resolve({ error: { message: "Forbidden", status: 403 } });
  fieldsGate.resolve([{ id: "cf-1", name: "Size", type: "Text", options: [], projectId: 15 }]);

  const response = await pending;
  assert.equal(response.status, 403);
  assert.deepEqual(response.body, { success: false, error: "Forbidden" });
  assert.equal(response.body.customFields, undefined);
});
