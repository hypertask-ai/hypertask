const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { stubFlags } = require("./helpers/flags.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const pages = loadModule("src/lib/mcp/registry/pages.ts", {}, options);
const skills = loadModule("src/lib/mcp/registry/skills.ts", {}, options);
const pageTools = loadModule("src/lib/mcp-server/validations/page.validation.ts", {}, options);
const skillTools = loadModule("src/lib/mcp-server/validations/skill.validation.ts", {}, options);

const auth = {
  validateMcpAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
  checkMcpRateLimit: async () => null,
  createUnauthorizedResponse: () => Response.json({}, { status: 401 }),
};
const routeStubs = {
  "@/lib/mcp/auth": auth,
  "@/lib/mcp/routeWrapper": {
    wrapMcpRoute: (handler) => handler,
    validateMcpRouteAuth: auth.validateMcpAuth,
    checkMcpRouteRateLimit: auth.checkMcpRateLimit,
  },
  "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: (_request, error) => assert.fail(error) },
  "@/lib/mcp/agents/scopes": { requireRole: async () => null },
  "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
  "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  "@/lib/planLimits": { isPlanLimitReachedError: () => false },
  "@/lib/flags": stubFlags({}),
};

async function send(file, method, target, body, stubs, context) {
  const operation = loadModule(`src/lib/mcp/operations/${file}/operation.ts`, { ...routeStubs, ...stubs });
  const request = new NextRequest(`http://localhost/api/mcp/${target}`, body === undefined ? { method } : { method, body: JSON.stringify(body) });
  const response = await operation[method](request, context);
  return { status: response.status, body: await response.json() };
}

async function callPages(operation, { method = "GET", query = "", body, stubs } = {}) {
  const calls = [];
  const page = { id: 9, publicId: "page-nine", title: "Page", version: 2, projectId: 15, contentHtml: "<p>x</p>", linkedTasks: [], subPages: [] };
  const record = (name, value) => async (args) => { calls.push([name, args]); return value; };
  const result = await send(`pages/${operation}`, method, `pages/${operation}?${query}`, body, {
    "@/lib/prisma": { __esModule: true, default: { project: { findMany: async () => [{ id: 15 }] } } },
    "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({ error: null }) },
    "@/lib/mcp/tasks/resolveTask": {
      validateTaskIdentifier: ({ task_id, ticket_number, unique_index }) => (task_id || ticket_number || unique_index
        ? { valid: true }
        : { valid: false, code: "missing_field", field: "task_id", error: "Task required" }),
      findTaskByIdentifier: async (_user, identifier) => { calls.push(["findTask", identifier]); return { id: 150, projectId: 15 }; },
      taskIdentifierErrorResponse: () => null,
    },
    "@/lib/mcp/featureCatalog": { getFeaturePageWarnings: async () => [] },
    "@/lib/mcp/idempotency/idempotencyStore": {
      IdempotencyAccessError: class extends Error {},
      IdempotencyInProgressError: class extends Error {},
      normalizeIdempotencyKey: () => null,
      withIdempotency: async (_name, _user, _key, _body, run) => run(),
    },
    "@/utils/controllers/pages/standalonePagesEnabled": { standalonePagesEnabled: async () => true },
    "@/utils/controllers/pages/standaloneContent": { storedPageContentType: async ({ contentType }) => contentType },
    "@/utils/controllers/pages/htmlToMarkdown": { htmlToMarkdown: (html) => html, htmlToMarkdownWithTables: () => "x" },
    "@/utils/controllers/pages/htmlCanvas": { decodeHtmlCanvas: () => null },
    "@/utils/controllers/pages/pageService": {
      PageArchivedError: class extends Error {},
      PageConflictError: class extends Error {},
      getPage: record("getPage", page),
      createPage: record("createPage", page),
      updatePage: record("updatePage", page),
      listPages: record("listPages", [{ id: 9 }]),
      searchPages: record("searchPages", [{ id: 9, contentText: "x".repeat(300) }]),
      restorePageVersion: record("restorePageVersion", page),
    },
    ...stubs,
  });
  return { ...result, args: (name) => calls.find(([called]) => called === name)?.[1] };
}

function callSkills(file, method, { query = "", body, stubs, skillId } = {}) {
  const writes = [];
  const save = async ({ data }) => { writes.push(data); return { id: 3, ...data }; };
  return send(`skills${file}`, method, `skills?${query}`, body, {
    "@/lib/prisma": { __esModule: true, default: { aI_Skill: { findMany: async () => [{ id: 3, name: "Review", slug: "review", enabled: true }], create: save, update: save } } },
    "@/app/api/ai/_lib/customInstructions": { assertProjectAccess: async () => {}, withScopedProjectWrite: async () => assert.fail("unscoped callers write directly") },
    "@/app/api/ai/_lib/skillAccess": {
      assertSkillScopeAccess: async (userId, scope, projectId) => (scope === "user" ? { userId, projectId: null } : { userId: null, projectId }),
      getAccessibleSkill: async (_userId, id) => ({ id, slug: "review", enabled: true }),
      skillErrorResponse: (error) => Response.json({ error: error.message }, { status: 400 }),
    },
    "@/app/api/ai/_lib/skillImport": { importSkillsFromGitHub: async () => [{ slug: "review" }] },
    "@/lib/ai/builtinBoardSkills": { builtInBoardSkillsEnabled: async () => false, visibleBuiltInBoardSkills: () => [] },
    ...stubs,
  }, skillId === undefined ? undefined : { params: Promise.resolve({ skill_id: skillId }) }).then((result) => ({ ...result, writes }));
}

test("MCP tools use the registry request schemas", () => {
  for (const [schema, operation] of [
    [pageTools.getGetPageBaseSchema(), pages.pagesGetOperation],
    [pageTools.getUpdatePageBaseSchema(), pages.pagesUpdateOperation],
    [pageTools.SearchPagesInputSchema, pages.pagesSearchOperation],
    [pageTools.getPageHistoryBaseSchema(), pages.pagesVersionsOperation],
    [pageTools.getPageHistoryBaseSchema(), pages.pagesRestoreOperation],
    [pageTools.getPageHistoryBaseSchema(), pages.pagesArchiveOperation],
    [skillTools.ListSkillsInputSchema, skills.skillsListOperation],
    [skillTools.GetSkillInputSchema, skills.skillsGetOperation],
    [skillTools.getCreateSkillBaseSchema(), skills.skillsCreateOperation],
    [skillTools.getUpdateSkillBaseSchema(), skills.skillsUpdateOperation],
    [skillTools.DeleteSkillInputSchema, skills.skillsDeleteOperation],
    [skillTools.getImportSkillsBaseSchema(), skills.skillsImportOperation],
  ]) assert.equal(schema, operation.request, `${operation.method} ${operation.path}`);
  for (const [schema, operation] of [
    [pageTools.CreatePageInputSchema, pages.pagesCreateOperation],
    [pageTools.ListPagesInputSchema, pages.pagesListOperation],
  ]) {
    assert.deepEqual(Object.keys(schema.shape), Object.keys(operation.request.shape));
    for (const [name, field] of Object.entries(schema.shape)) assert.equal(field, operation.request.shape[name], name);
  }
});

test("REST and MCP share the same field schemas", () => {
  const { pagesGetOperation, pagesSearchOperation } = pages;
  const { skillsListOperation, skillsGetOperation, skillsCreateOperation, skillsUpdateOperation, skillsImportOperation } = skills;
  assert.equal(pagesGetOperation.restRequest.shape.format, pagesGetOperation.request.shape.format);
  assert.equal(pagesSearchOperation.restRequest.shape.q, pagesSearchOperation.request.shape.query);
  assert.equal(skillsListOperation.restRequest.shape.project_id, skillsListOperation.request.shape.project_id);
  assert.equal(skillsGetOperation.restRequest.shape.skill_id, skillsGetOperation.request.shape.skill_id);
  assert.equal(skillsCreateOperation.restRequest.shape.scope, skillsCreateOperation.request.shape.scope);
  assert.equal(skillsCreateOperation.restRequest.shape.enabled.unwrap(), skillsCreateOperation.request.shape.enabled);
  assert.equal(skillsUpdateOperation.restRequest.shape.enabled, skillsUpdateOperation.request.shape.enabled);
  assert.equal(skillsImportOperation.restRequest.shape.scope, skillsImportOperation.request.shape.scope.unwrap());
  assert.equal(skillsImportOperation.restRequest.shape.dry_run.unwrap(), skillsImportOperation.request.shape.dry_run);
});

test("REST handlers read the registry", async () => {
  const never = pages.pagesSearchOperation.request.shape.query.refine(() => false, "swapped");
  const swap = (operation, field) => ({ ...operation, restRequest: operation.restRequest.extend({ [field]: never }) });
  const pageStub = { "@/lib/mcp/registry/pages": { ...pages, pagesGetOperation: swap(pages.pagesGetOperation, "format") } };
  assert.equal((await callPages("get", { query: "id=9&format=html" })).status, 200);
  assert.equal((await callPages("get", { query: "id=9&format=html", stubs: pageStub })).status, 400);
  const skillStub = { "@/lib/mcp/registry/skills": { ...skills, skillsListOperation: swap(skills.skillsListOperation, "project_id") } };
  assert.equal((await callSkills("", "GET", { query: "project_id=15" })).status, 200);
  assert.equal((await callSkills("", "GET", { query: "project_id=15", stubs: skillStub })).status, 400);
});

test("legacy page create inputs still work", async () => {
  const content = "x".repeat(100_001);
  const { status, body, args } = await callPages("create", {
    method: "POST",
    body: { ticket_number: " HTPR-1 ", content, content_type: null, title: "t".repeat(501), unknown: 1 },
  });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(args("findTask").ticket_number, "HTPR-1");
  assert.equal(args("createPage").contentType, "markdown");
  assert.equal(args("createPage").content, content);
  assert.deepEqual(pages.pagesCreateOperation.response.parse(body), body);
  const canvas = await callPages("create", { method: "POST", body: { task_id: 1, content: "", content_type: "html_canvas" } });
  assert.equal(canvas.args("createPage").contentType, "html_canvas");
});

test("legacy page update inputs still work", async () => {
  const { status, body, args } = await callPages("update", {
    method: "POST",
    body: { page_id: "9", content: "x", content_type: null, mode: null, title: " New ", note: "n".repeat(1_001) },
  });
  assert.equal(status, 200, JSON.stringify(body));
  const update = args("updatePage");
  assert.deepEqual([update.title, update.contentType, update.mode, update.note.length], ["New", undefined, "replace", 1_001]);
  assert.deepEqual(pages.pagesUpdateOperation.response.parse(body), body);
  const titleOnly = await callPages("update", { method: "POST", body: { id: 9, title: "New", content_type: "pdf", mode: "swap" } });
  assert.equal(titleOnly.status, 200, JSON.stringify(titleOnly.body));
});

for (const [query, expected] of [
  ["project_id=15", { projectId: 15 }],
  ["task_id=0150", { taskId: 150 }],
  ["unique_index=1&project_id=15&unknown=1", { taskId: 150 }],
]) {
  test(`legacy GET /api/mcp/pages/list?${query} still lists pages`, async () => {
    const { status, body, args } = await callPages("list", { query });
    assert.equal(status, 200, JSON.stringify(body));
    for (const [name, value] of Object.entries(expected)) assert.equal(args("listPages")[name], value);
    assert.deepEqual(pages.pagesListOperation.response.parse(body), body);
  });
}

test("page search trims q and restore takes a numeric version", async () => {
  const search = await callPages("search", { query: "q=%20roadmap%20" });
  assert.equal(search.status, 200, JSON.stringify(search.body));
  assert.equal(search.args("searchPages").query, "roadmap");
  assert.equal(search.body.pages[0].snippet.length, 200);
  const restore = await callPages("restore", { method: "POST", body: { id: 9, version_id: 5 } });
  assert.equal(restore.args("restorePageVersion").versionId, 5);
  assert.deepEqual(pages.pagesRestoreOperation.response.parse(restore.body), restore.body);
});

for (const [operation, input, code, field, error, allowed_values] of [
  ["create", { body: {} }, "missing_field", "task_id", "Task required"],
  ["create", { body: { task_id: "1", content: "x" } }, "invalid_field", "task_id", "task_id must be a positive integer"],
  ["create", { body: { ticket_number: " " } }, "invalid_field", "ticket_number", "ticket_number must be a non-empty string"],
  ["create", { body: { task_id: 1, content_type: "pdf" } }, "missing_field", "content", "content must be a string"],
  ["create", { body: { task_id: 1, content: "x", content_type: "pdf" } }, "invalid_field", "content_type", "Invalid content_type. Must be one of: markdown, html", ["markdown", "html", "html_canvas"]],
  ["create", { body: { task_id: 1, content: "x", parent_page_id: null } }, "invalid_field", "parent_page_id", "parent_page_id must be a positive integer"],
  ["update", { body: { id: 9 } }, "missing_field", "title", "title or content must be provided"],
  ["update", { body: { id: 9, title: " " } }, "invalid_field", "title", "title must be a non-empty string of at most 500 characters"],
  ["update", { body: { id: 9, content: "x", mode: "swap" } }, "invalid_field", "mode", "Invalid mode. Must be one of: replace, append, prepend", ["replace", "append", "prepend"]],
  ["update", { body: { id: 9, content: "x", if_version: "2" } }, "invalid_field", "if_version", "if_version must be a positive integer"],
  ["restore", { body: { id: 9 } }, "missing_field", "version_id", "version_id must be a positive integer"],
  ["get", { query: "id=9&format=pdf" }, "invalid_field", "format", "Invalid format. Must be one of: markdown, html", ["markdown", "html"]],
  ["get", { query: "id=0" }, "invalid_field", "id", "id must be a page publicId or positive numeric ID"],
  ["list", { query: "task_id=1.5" }, "invalid_field", "task_id", "task_id must be a positive integer"],
  ["list", { query: "project_id=" }, "invalid_field", "project_id", "project_id must be a positive integer"],
  ["search", { query: "q=%20" }, "missing_field", "q", "Search query q is required"],
  ["search", { query: `q=${"x".repeat(201)}` }, "invalid_field", "q", "Search query must be 200 characters or less"],
]) {
  test(`pages ${operation} keeps its refusal for ${JSON.stringify(input).slice(0, 80)}`, async () => {
    const response = await callPages(operation, { method: input.body ? "POST" : "GET", ...input });
    assert.equal(response.status, 400);
    assert.deepEqual(response.body, { success: false, error, code, field, ...(allowed_values && { allowed_values }) });
  });
}

test("legacy skill inputs still work", async () => {
  const list = await callSkills("", "GET", { query: "project_id=" });
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(skills.skillsListOperation.response.parse(list.body), list.body);

  const created = await callSkills("", "POST", { body: { name: " Review ", slug: "", body: "Do it", description: null, argument_hint: null, unknown: 1 } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual([created.writes[0].name, created.writes[0].slug, created.writes[0].enabled, created.writes[0].userId], ["Review", "review", true, 6]);
  assert.deepEqual(skills.skillsCreateOperation.response.parse(created.body), created.body);

  const raw = await callSkills("", "POST", { body: { raw_markdown: "---\nname: Review\ndescription: Checks\n---\nDo it" } });
  assert.equal(raw.status, 201, JSON.stringify(raw.body));

  const updated = await callSkills("/[skill_id]", "PATCH", { skillId: "3", body: { description: null, enabled: false } });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.deepEqual(updated.writes, [{ description: null, enabled: false }]);

  const preview = await callSkills("/import", "POST", { body: { url: "https://github.com/a/b", scope: "project", project_id: "15", dry_run: true, slugs: [] } });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.deepEqual(skills.skillsImportOperation.response.parse(preview.body), preview.body);
});

test("skill refusals keep their status and message", async () => {
  for (const project_id of ["abc", "0", "1.5"]) {
    const { status, body } = await callSkills("", "GET", { query: `project_id=${project_id}` });
    assert.equal(status, 400);
    assert.deepEqual([body.field, body.error], ["project_id", "project_id must be a positive integer"]);
  }
  const { status, body } = await callSkills("/[skill_id]", "GET", { skillId: "abc" });
  assert.equal(status, 400);
  assert.deepEqual([body.field, body.error], ["skill_id", "Invalid skill id"]);
  assert.equal((await callSkills("", "POST", { body: { name: "", body: "Do it" } })).status, 400);
  assert.equal((await callSkills("/import", "POST", { body: { url: "https://github.com/a/b", dry_run: true } })).status, 400);
});
