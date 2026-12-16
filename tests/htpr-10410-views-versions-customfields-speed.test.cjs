const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("createView overlaps labels and assignees filters and user and agent lookups", async () => {
  const started = [];
  const gates = {
    labels: deferred(),
    memberIds: deferred(),
    users: deferred(),
    agents: deferred(),
  };
  const prisma = {
    view: {
      findFirst: async () => null,
      create: async ({ data }) => ({
        id: "view-1",
        title: data.title,
        visibility: data.visibility,
      }),
    },
    project_View: { upsert: async () => ({ id: "pv-1" }) },
    label: {
      findMany: async () => {
        started.push("labels");
        return gates.labels.promise;
      },
    },
    user: {
      findMany: async () => {
        started.push("users");
        return gates.users.promise;
      },
    },
    agent: {
      findMany: async () => {
        started.push("agents");
        return gates.agents.promise;
      },
    },
  };
  prisma.$transaction = async (run) => run(prisma);
  const errors = loadModule("src/lib/mcp-server/utils/errors.ts", {});
  const { createView } = loadModule("src/lib/mcp/views/services.ts", {
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": {
      savedViewBoardAccessWhere: () => ({}),
    },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": {
      getUniqueSlug: async () => null,
      getViewUrl: (projectId, slug) => `/project/${projectId}/view/${slug}`,
    },
    "@/lib/mcp/tasks/services": {
      matchLabelIds: (labels, names) => ({
        ids: labels
          .filter((label) => names.includes(label.value))
          .map((label) => label.id),
        unresolved: names.filter(
          (name) => !labels.some((label) => label.value === name)
        ),
      }),
      validateProjectAccess: async () => ({}),
      validateProjectMemberIds: async () => {
        started.push("member-ids");
        return gates.memberIds.promise;
      },
    },
    "@/lib/mcp-server/utils/errors": errors,
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {
      sanitizeBoardFilters: (value) => value,
    },
    "@/models/Views/model": { DEFAULT_SUBTASK_SETTING: "Show" },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": {
      sanitizeSortingStack: () => [],
    },
    "@/utils/controllers/projects/views/boardFilterWriteLock": {
      acquireBoardFilterWriteLock: async () => {},
      assertViewIsNotManagedSmartSplit: async () => {},
      validateBoardFilterLabelReferences: async () => {},
    },
    "./nativeBoardSettings": {
      allBoardColumns: async () => [
        { id: 1, section_title: "Todo", visibility: true },
      ],
      canonicalBoardColumns: async () => [],
      normalizeNativeBoardFilters: (value) => value,
    },
    "@prisma/client": {
      EmptySections: { Show: "Show", Hidden: "Hidden" },
      Prisma: {},
      SortingMode: {},
      SortingOrder: {},
      SubtaskSetting: {},
      ViewVisibility: {},
    },
  });

  const pending = createView({
    projectId: 15,
    userId: 6,
    title: "Overlapped view",
    filters: { label_names: ["Bug"], assignee_ids: [42, "agent-1"] },
  });
  await settle();
  assert.deepEqual([...started].sort(), ["labels", "member-ids"]);

  gates.memberIds.resolve({ invalidIds: [], error: null });
  await settle();
  assert.deepEqual([...started].sort(), [
    "agents",
    "labels",
    "member-ids",
    "users",
  ]);

  gates.labels.resolve([{ id: "label-1", value: "Bug" }]);
  gates.users.resolve([
    { id: 42, uid: "firebase-42", displayName: "Person", photoURL: null },
  ]);
  gates.agents.resolve([{ id: "agent-1", displayName: "Agent" }]);

  const view = await pending;
  assert.equal(view.title, "Overlapped view");
  assert.deepEqual(view.filters, {
    matchFilters: "ANY",
    addedFilters: [
      { type: "Labels", searchPayload: [{ id: "label-1" }] },
      {
        type: "Assignees",
        searchPayload: [
          { id: 42, uid: "firebase-42", displayName: "Person", photoURL: null },
          { id: "agent-1", displayName: "Agent" },
        ],
      },
    ],
  });
});

function loadDescriptionVersions({ prisma, access, htmlToMarkdown }) {
  return loadModule(
    "src/lib/mcp/operations/tasks/description-versions/operation.ts",
    {
      "next/server": {
        NextRequest: class {},
        NextResponse: {
          json: (body, init = {}) => ({
            body,
            status: init.status ?? 200,
          }),
        },
      },
      "@/lib/api/refusal": {
        refusalOf: () => null,
        refusalResponse: () => null,
      },
      "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
      "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler },
      "@/lib/prisma": { default: prisma },
      "@/utils/controllers/projects/getAllIncludes": {
        ["getProject" + "Where"]: () => ({}),
      },
      "@/lib/mcp/auth": {
        validateMcpAuth: async () => ({
          user: { id: 6 },
          agentId: null,
          teamScope: null,
        }),
        checkMcpRateLimit: async () => null,
      },
      "@/lib/mcp/tasks/services": { validateProjectAccess: access },
      "@/lib/mcp/tasks/resolveTask": {
        resolveTaskIdOnly: async () => 55,
        taskIdentifierErrorResponse: () => null,
      },
      "@/utils/controllers/pages/htmlToMarkdown": { htmlToMarkdown },
    }
  );
}

test("description versions read starts concurrently with task lookup and returns mapped markdown", async () => {
  const started = [];
  const gates = { task: deferred(), versions: deferred() };
  let versionArgs;
  const prisma = {
    task: {
      findUnique: async () => {
        started.push("task");
        return gates.task.promise;
      },
    },
    docVersion: {
      findMany: async (args) => {
        started.push("versions");
        versionArgs = args;
        return gates.versions.promise;
      },
    },
  };
  const { GET } = loadDescriptionVersions({
    prisma,
    access: async () => ({ error: null }),
    htmlToMarkdown: (html) => `md:${html}`,
  });

  const pending = GET({
    nextUrl: { searchParams: new URLSearchParams("task_id=55") },
  });
  await settle();
  assert.deepEqual([...started].sort(), ["task", "versions"]);

  gates.task.resolve({ projectId: 15 });
  await settle();
  const createdAt = new Date("2026-01-02T03:04:05.000Z");
  gates.versions.resolve([
    {
      id: 9,
      version: 2,
      contentHtml: "<p>Hello</p>",
      authorId: 6,
      agentId: "agent-1",
      note: "edit",
      createdAt,
    },
  ]);

  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    versions: [
      {
        id: 9,
        version: 2,
        content: "md:<p>Hello</p>",
        author_id: 6,
        agent_id: "agent-1",
        note: "edit",
        created_at: createdAt,
      },
    ],
  });
  assert.deepEqual(versionArgs, {
    where: { entityType: "task_description", entityId: 55 },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
    select: {
      id: true,
      version: true,
      contentHtml: true,
      authorId: true,
      agentId: true,
      note: true,
      createdAt: true,
    },
  });
});

test("description versions read returns 404 without leaking versions when the task is missing", async () => {
  const started = [];
  const gates = { task: deferred(), versions: deferred() };
  const prisma = {
    task: {
      findUnique: async () => {
        started.push("task");
        return gates.task.promise;
      },
    },
    docVersion: {
      findMany: async () => {
        started.push("versions");
        return gates.versions.promise;
      },
    },
  };
  const { GET } = loadDescriptionVersions({
    prisma,
    access: async () => ({ error: null }),
    htmlToMarkdown: (html) => html,
  });

  const pending = GET({
    nextUrl: { searchParams: new URLSearchParams("task_id=55") },
  });
  await settle();
  assert.deepEqual([...started].sort(), ["task", "versions"]);

  gates.versions.resolve([
    {
      id: 1,
      version: 1,
      contentHtml: "<p>Secret</p>",
      authorId: 6,
      agentId: null,
      note: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    },
  ]);
  await settle();
  gates.task.resolve(null);

  const response = await pending;
  assert.equal(response.status, 404);
  assert.deepEqual(response.body, {
    success: false,
    error: "Task not found",
    code: "not_found",
    field: "task_id",
  });
  assert.equal(response.body.versions, undefined);
});

function customFieldsController(transaction) {
  return loadModule("src/utils/controllers/customFields/index.ts", {
    "@/lib/prisma": {
      default: { $transaction: transaction },
    },
    "@prisma/client": { CustomFieldType: {} },
  });
}

test("createCustomField overlaps existence, count and ranking reads inside the transaction", async () => {
  const started = [];
  const gates = {
    existing: deferred(),
    count: deferred(),
    last: deferred(),
  };
  let findUniqueArgs;
  let countArgs;
  let findFirstArgs;
  const createCalls = [];
  let transactionOptions;
  const tx = {
    customField: {
      findUnique: async (args) => {
        started.push("existing");
        findUniqueArgs = args;
        return gates.existing.promise;
      },
      count: async (args) => {
        started.push("count");
        countArgs = args;
        return gates.count.promise;
      },
      findFirst: async (args) => {
        started.push("last");
        findFirstArgs = args;
        return gates.last.promise;
      },
      create: async (args) => {
        createCalls.push(args);
        return { id: "cf-1", ...args.data };
      },
    },
  };
  const customFields = customFieldsController(async (run, options) => {
    transactionOptions = options;
    return run(tx);
  });

  const pending = customFields.createCustomField(15, "  Size  ", "Text");
  await settle();
  assert.deepEqual([...started].sort(), ["count", "existing", "last"]);

  gates.existing.resolve(null);
  gates.count.resolve(0);
  gates.last.resolve({ ranking: "000002" });
  const created = await pending;

  assert.deepEqual(transactionOptions, { isolationLevel: "Serializable" });
  assert.deepEqual(findUniqueArgs, {
    where: { projectId_name: { projectId: 15, name: "Size" } },
  });
  assert.deepEqual(countArgs, { where: { projectId: 15 } });
  assert.deepEqual(findFirstArgs, {
    where: { projectId: 15 },
    orderBy: { ranking: "desc" },
    select: { ranking: true },
  });
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].data.projectId, 15);
  assert.equal(createCalls[0].data.name, "Size");
  assert.equal(createCalls[0].data.ranking, "000003");
  assert.equal(created.id, "cf-1");
  assert.equal(created.ranking, "000003");
});

test("createCustomField keeps duplicate and field-limit checks after overlapping reads", async () => {
  const duplicateField = { id: "cf-existing", name: "Size" };
  const duplicateStarted = [];
  const duplicateGates = {
    existing: deferred(),
    count: deferred(),
    last: deferred(),
  };
  let duplicateCreates = 0;
  const duplicateTx = {
    customField: {
      findUnique: async () => {
        duplicateStarted.push("existing");
        return duplicateGates.existing.promise;
      },
      count: async () => {
        duplicateStarted.push("count");
        return duplicateGates.count.promise;
      },
      findFirst: async () => {
        duplicateStarted.push("last");
        return duplicateGates.last.promise;
      },
      create: async () => {
        duplicateCreates += 1;
        return {};
      },
    },
  };
  const duplicateController = customFieldsController(async (run) => run(duplicateTx));
  const duplicatePending = duplicateController.createCustomField(15, "Size", "Text");
  await settle();
  assert.deepEqual([...duplicateStarted].sort(), ["count", "existing", "last"]);
  duplicateGates.existing.resolve(duplicateField);
  duplicateGates.count.resolve(duplicateController.CUSTOM_FIELDS_PER_PROJECT_MAX);
  duplicateGates.last.resolve({ ranking: "000050" });
  assert.equal(await duplicatePending, duplicateField);
  assert.equal(duplicateCreates, 0);

  const limitStarted = [];
  const limitGates = {
    existing: deferred(),
    count: deferred(),
    last: deferred(),
  };
  let limitCreates = 0;
  const limitTx = {
    customField: {
      findUnique: async () => {
        limitStarted.push("existing");
        return limitGates.existing.promise;
      },
      count: async () => {
        limitStarted.push("count");
        return limitGates.count.promise;
      },
      findFirst: async () => {
        limitStarted.push("last");
        return limitGates.last.promise;
      },
      create: async () => {
        limitCreates += 1;
        return {};
      },
    },
  };
  const limitController = customFieldsController(async (run) => run(limitTx));
  const limitPending = limitController.createCustomField(15, "Size", "Text");
  await settle();
  assert.deepEqual([...limitStarted].sort(), ["count", "existing", "last"]);
  limitGates.existing.resolve(null);
  limitGates.count.resolve(limitController.CUSTOM_FIELDS_PER_PROJECT_MAX);
  limitGates.last.resolve({ ranking: "000050" });
  await assert.rejects(limitPending, (error) => {
    assert.equal(error instanceof limitController.CustomFieldValidationError, true);
    assert.equal(error.field, "name");
    assert.equal(
      error.message,
      `A board can have at most ${limitController.CUSTOM_FIELDS_PER_PROJECT_MAX} custom fields`
    );
    return true;
  });
  assert.equal(limitCreates, 0);
});
