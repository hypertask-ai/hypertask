const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("createView overlaps labels and assignees filters and user and agent lookups", async () => {
  const started = [];
  const gates = { labels: deferred(), memberIds: deferred(), users: deferred(), agents: deferred() };
  const prisma = {
    view: { findFirst: async () => null, create: async ({ data }) => ({ id: "view-1", title: data.title, visibility: data.visibility }) },
    project_View: { upsert: async () => ({ id: "pv-1" }) },
    label: { findMany: async () => { started.push("labels"); return gates.labels.promise; } },
    user: { findMany: async () => { started.push("users"); return gates.users.promise; } },
    agent: { findMany: async () => { started.push("agents"); return gates.agents.promise; } },
  };
  prisma.$transaction = async (run) => run(prisma);
  const errors = loadModule("src/lib/mcp-server/utils/errors.ts", {});
  const { createView } = loadModule("src/lib/mcp/views/services.ts", {
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { savedViewBoardAccessWhere: () => ({}) },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": { getUniqueSlug: async () => null, getViewUrl: (projectId, slug) => `/project/${projectId}/view/${slug}` },
    "@/lib/mcp/tasks/services": {
      matchLabelIds: (labels, names) => ({ ids: labels.filter((l) => names.includes(l.value)).map((l) => l.id), unresolved: names.filter((n) => !labels.some((l) => l.value === n)) }),
      validateProjectAccess: async () => ({}),
      validateProjectMemberIds: async () => { started.push("member-ids"); return gates.memberIds.promise; },
    },
    "@/lib/mcp-server/utils/errors": errors,
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeBoardFilters: (value) => value },
    "@/models/Views/model": { DEFAULT_SUBTASK_SETTING: "Show" },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { sanitizeSortingStack: () => [] },
    "@/utils/controllers/projects/views/boardFilterWriteLock": { acquireBoardFilterWriteLock: async () => {}, assertViewIsNotManagedSmartSplit: async () => {}, validateBoardFilterLabelReferences: async () => {} },
    "./nativeBoardSettings": { allBoardColumns: async () => [{ id: 1, section_title: "Todo", visibility: true }], canonicalBoardColumns: async () => [], normalizeNativeBoardFilters: (value) => value },
    "@prisma/client": { EmptySections: { Show: "Show", Hidden: "Hidden" }, Prisma: {}, SortingMode: {}, SortingOrder: {}, SubtaskSetting: {}, ViewVisibility: {} },
  });

  const pending = createView({ projectId: 15, userId: 6, title: "Overlapped view", filters: { label_names: ["Bug"], assignee_ids: [42, "agent-1"] } });
  await settle();
  assert.deepEqual([...started].sort(), ["agents", "labels", "member-ids"]);
  gates.memberIds.resolve({ invalidIds: [], error: null });
  await settle();
  assert.deepEqual([...started].sort(), ["agents", "labels", "member-ids", "users"]);
  gates.labels.resolve([{ id: "label-1", value: "Bug" }]);
  gates.users.resolve([{ id: 42, uid: "firebase-42", displayName: "Person", photoURL: null }]);
  gates.agents.resolve([{ id: "agent-1", displayName: "Agent" }]);
  const view = await pending;
  assert.equal(view.title, "Overlapped view");
  assert.deepEqual(view.filters, {
    matchFilters: "ANY",
    addedFilters: [
      { type: "Labels", searchPayload: [{ id: "label-1" }] },
      { type: "Assignees", searchPayload: [{ id: 42, uid: "firebase-42", displayName: "Person", photoURL: null }, { id: "agent-1", displayName: "Agent" }] },
    ],
  });
});

function loadDescriptionVersions({ prisma, access, htmlToMarkdown }) {
  return loadModule("src/lib/mcp/operations/tasks/description-versions/operation.ts", {
    "next/server": { NextRequest: class {}, NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/api/refusal": { refusalOf: () => null, refusalResponse: () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { ["getProject" + "Where"]: () => ({}) },
    "@/lib/mcp/auth": { validateMcpAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }), checkMcpRateLimit: async () => null },
    "@/lib/mcp/tasks/services": { validateProjectAccess: access },
    "@/lib/mcp/tasks/resolveTask": { resolveTaskIdOnly: async () => 55, taskIdentifierErrorResponse: () => null },
    "@/utils/controllers/pages/htmlToMarkdown": { htmlToMarkdown },
  });
}

test("description versions read starts concurrently with task lookup and returns mapped markdown", async () => {
  const started = [];
  const gates = { task: deferred(), versions: deferred() };
  let versionArgs;
  const prisma = {
    task: { findUnique: async () => { started.push("task"); return gates.task.promise; } },
    docVersion: { findMany: async (args) => { started.push("versions"); versionArgs = args; return gates.versions.promise; } },
  };
  const { GET } = loadDescriptionVersions({ prisma, access: async () => ({ error: null }), htmlToMarkdown: (html) => `md:${html}` });
  const pending = GET({ nextUrl: { searchParams: new URLSearchParams("task_id=55") } });
  await settle();
  assert.deepEqual([...started].sort(), ["task", "versions"]);
  gates.task.resolve({ projectId: 15 });
  await settle();
  const createdAt = new Date("2026-01-02T03:04:05.000Z");
  gates.versions.resolve([{ id: 9, version: 2, contentHtml: "<p>Hello</p>", authorId: 6, agentId: "agent-1", note: "edit", createdAt }]);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { versions: [{ id: 9, version: 2, content: "md:<p>Hello</p>", author_id: 6, agent_id: "agent-1", note: "edit", created_at: createdAt }] });
  assert.deepEqual(versionArgs, { where: { entityType: "task_description", entityId: 55 }, orderBy: [{ version: "desc" }, { createdAt: "desc" }], select: { id: true, version: true, contentHtml: true, authorId: true, agentId: true, note: true, createdAt: true } });
});

test("description versions read returns 404 without leaking versions when the task is missing", async () => {
  const started = [];
  const gates = { task: deferred(), versions: deferred() };
  const prisma = {
    task: { findUnique: async () => { started.push("task"); return gates.task.promise; } },
    docVersion: { findMany: async () => { started.push("versions"); return gates.versions.promise; } },
  };
  const { GET } = loadDescriptionVersions({ prisma, access: async () => ({ error: null }), htmlToMarkdown: (html) => html });
  const pending = GET({ nextUrl: { searchParams: new URLSearchParams("task_id=55") } });
  await settle();
  assert.deepEqual([...started].sort(), ["task", "versions"]);
  gates.versions.resolve([{ id: 1, version: 1, contentHtml: "<p>Secret</p>", authorId: 6, agentId: null, note: null, createdAt: new Date("2026-01-01T00:00:00.000Z") }]);
  await settle();
  gates.task.resolve(null);
  const response = await pending;
  assert.equal(response.status, 404);
  const { type, title, status, detail, ...legacy } = response.body;
  assert.deepEqual(legacy, { success: false, error: "Task not found", code: "not_found", field: "task_id" });
  assert.equal(response.body.versions, undefined);
});

const customFieldsController = (transaction) => loadModule("src/utils/controllers/customFields/index.ts", { "@/lib/prisma": { default: { $transaction: transaction } }, "@prisma/client": { CustomFieldType: {} } });

function customFieldHarness() {
  const started = [];
  const gates = { existing: deferred(), count: deferred(), last: deferred() };
  const calls = { create: [] };
  let transactionOptions;
  const tx = {
    customField: {
      findUnique: async (args) => { started.push("existing"); calls.findUnique = args; return gates.existing.promise; },
      count: async (args) => { started.push("count"); calls.count = args; return gates.count.promise; },
      findFirst: async (args) => { started.push("last"); calls.findFirst = args; return gates.last.promise; },
      create: async (args) => { calls.create.push(args); return { id: "cf-1", ...args.data }; },
    },
  };
  const controller = customFieldsController(async (run, options) => { transactionOptions = options; return run(tx); });
  return { started, gates, calls, controller, getOptions: () => transactionOptions };
}

test("createCustomField overlaps existence, count and ranking reads inside the transaction", async () => {
  const h = customFieldHarness();
  const pending = h.controller.createCustomField(15, "  Size  ", "Text");
  await settle();
  assert.deepEqual([...h.started].sort(), ["count", "existing", "last"]);
  h.gates.existing.resolve(null);
  h.gates.count.resolve(0);
  h.gates.last.resolve({ ranking: "000002" });
  const created = await pending;
  assert.deepEqual(h.getOptions(), { isolationLevel: "Serializable" });
  assert.deepEqual(h.calls.findUnique, { where: { projectId_name: { projectId: 15, name: "Size" } } });
  assert.deepEqual(h.calls.count, { where: { projectId: 15 } });
  assert.deepEqual(h.calls.findFirst, { where: { projectId: 15 }, orderBy: { ranking: "desc" }, select: { ranking: true } });
  assert.equal(h.calls.create.length, 1);
  assert.equal(created.ranking, "000003");
});

test("createCustomField keeps duplicate and field-limit checks after overlapping reads", async () => {
  const dup = customFieldHarness();
  const dupField = { id: "cf-existing", name: "Size" };
  const dupPending = dup.controller.createCustomField(15, "Size", "Text");
  await settle();
  assert.deepEqual([...dup.started].sort(), ["count", "existing", "last"]);
  dup.gates.existing.resolve(dupField);
  dup.gates.count.resolve(dup.controller.CUSTOM_FIELDS_PER_PROJECT_MAX);
  dup.gates.last.resolve({ ranking: "000050" });
  assert.equal(await dupPending, dupField);
  assert.equal(dup.calls.create.length, 0);

  const lim = customFieldHarness();
  const limPending = lim.controller.createCustomField(15, "Size", "Text");
  await settle();
  assert.deepEqual([...lim.started].sort(), ["count", "existing", "last"]);
  lim.gates.existing.resolve(null);
  lim.gates.count.resolve(lim.controller.CUSTOM_FIELDS_PER_PROJECT_MAX);
  lim.gates.last.resolve({ ranking: "000050" });
  await assert.rejects(limPending, (error) => error instanceof lim.controller.CustomFieldValidationError && error.field === "name");
  assert.equal(lim.calls.create.length, 0);
});
