const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const ts = require("typescript");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const spec = require("../src/generated/openapi.json");

const INT4_MAX = 2147483647;
const OPS = "src/lib/mcp/operations";
const BOARD = `${OPS}/projects/[projectId]`;
const TOO_BIG = ["2147483648", "99999999999999999999"];
const MALFORMED = ["15abc", "0", "-1", "1.5", "1e3"];
const context = { user: { id: 6 }, agentId: null, teamScope: null };

function databaseError() {
  const error = new Error("\nInvalid `prisma.project.findFirst()` invocation:\n\nUnable to fit integer value into an INT4");
  return Object.assign(error, { name: "PrismaClientKnownRequestError", code: "P2020" });
}

function stubs({ prisma = {}, assertProjectAccess = async () => ({ id: 15 }) } = {}) {
  const auth = { validateMcpAuth: async () => context, checkMcpRateLimit: async () => null, createUnauthorizedResponse: () => Response.json({}, { status: 401 }) };
  const customInstructions = { assertProjectAccess, withScopedProjectWrite: async (_principal, _projectId, write) => write(prisma) };
  const inert = [
    "@/lib/auth/agentScope", "@/lib/auth/sessionUserRecord", "@/lib/db/softDeleteReads", "@/lib/agents/writingEnforcement", "@/lib/mcp/agents", "@/lib/mcp/comments/visibleReactionAgents", "@/lib/mcp/views/services",
    "@/lib/media/inlineAgentImages.server", "@/lib/mcp/normalizeBlockHtml", "@/utils/helperFunctions/sanitizeRichHtml", "@/utils/helperFunctions/multiPages", "@/utils/helperFunctions/markdownToHtml", "@/utils/controllers/comments/deleteCommentService", "@/utils/controllers/comments/processMentions", "@/utils/controllers/comments/updateCommentService", "@/utils/controllers/projects/update",
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions", "@/utils/controllers/tasks/assertTaskAccess", "@/utils/controllers/urls/extractUrlsFromContent", "@/utils/helperFunctions/Views/BoardFilterSanitizer",
    "@/lib/github/boardRepositories", "@/lib/mcp/agents/delegatedAccess", "@/lib/mcp/agents/scopes",
    "@/lib/mcp/idempotency/idempotentResponse", "@/lib/mcp/projects/addMemberTarget", "@/lib/mcp/sections/services", "@/lib/mcp/tasks/services", "@/lib/realtime/server",
    "@/pages/api/invite/createInviteLink", "@/utils/controllers/agents/boardMembers", "@/utils/controllers/members/addExistingUserToProject",
    "@/utils/controllers/pages/htmlCanvas", "@/utils/controllers/pages/htmlToMarkdown", "@/utils/controllers/pages/pageService",
    "@/utils/controllers/pages/standalonePagesEnabled", "@/utils/controllers/projects/boardQuota", "@/utils/controllers/projects/delete",
    "@/utils/controllers/projects/getProjectMembers", "@/utils/controllers/projects/hygiene", "@/utils/controllers/projects/isProjectAdmin",
  ];
  return {
    ...Object.fromEntries(inert.map((name) => [name, {}])),
    "@/lib/prisma": { default: prisma },
    "@/lib/mcp/auth": auth,
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: auth.validateMcpAuth,
      checkMcpRouteRateLimit: auth.checkMcpRateLimit,
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }),
    },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/flags": {
      HTPR_7663_SCOPED_AGENT_SKILLS_FLAG: "htpr-7663-scoped-agent-skills",
      ...stubFlags({
        "htpr-7515-connect-github-per-board": true,
        "htpr-10265-agent-self-join": true,
        "htpr-7663-scoped-agent-skills": true,
      }),
    },
    "@/lib/aiModelOptions": { getAiModelOptionById: () => undefined },
    "@/lib/ai/builtinBoardSkills": { visibleBuiltInBoardSkills: () => [] },
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => false },
    "@/app/api/ai/_lib/customInstructions": customInstructions,
    "./customInstructions": customInstructions,
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}), getProjectListingWhere: () => ({}), taskWriteAccessWhere: () => ({}) },
  };
}

async function call(file, method, { query = "", params = {}, body, ...options } = {}) {
  const operation = loadModule(file, stubs(options));
  const init = body === undefined ? { method } : { method, body: typeof body === "string" ? body : JSON.stringify(body) };
  const response = await operation[method](new NextRequest(`https://app.hypertask.ai/api/mcp/test?${query}`, init), { params: Promise.resolve(params) });
  return { status: response.status, body: await response.json() };
}

const boardRoutes = [
  ["github", ["GET", "PUT"]], ["instructions", ["GET", "PUT"]], ["labels", ["GET", "POST"]], ["manifest", ["GET"]],
  ["members", ["GET", "POST"]], ["playbook", ["GET", "PUT"]], ["sections", ["GET", "POST"]], ["sections/[sectionId]", ["PATCH", "DELETE"]],
];

for (const [route, methods] of boardRoutes) {
  for (const method of methods) {
    test(`${method} ${route} refuses oversized and malformed board ids with invalid_field`, async () => {
      for (const projectId of [...TOO_BIG, ...MALFORMED]) {
        const body = method === "GET" ? undefined : {};
        const result = await call(`${BOARD}/${route}/operation.ts`, method, { params: { projectId, sectionId: "4" }, body });
        assert.deepEqual([result.status, result.body.code], [400, "invalid_field"], `${projectId}: ${JSON.stringify(result.body)}`);
      }
    });
  }
}

test("section writes refuse oversized section ids and move targets", async () => {
  const file = `${BOARD}/sections/[sectionId]/operation.ts`;
  for (const sectionId of [...TOO_BIG, ...MALFORMED]) {
    for (const method of ["PATCH", "DELETE"]) {
      const result = await call(file, method, { params: { projectId: "15", sectionId }, body: {} });
      assert.deepEqual([result.status, result.body.code, result.body.details.field], [400, "invalid_field", "sectionId"]);
    }
  }
  for (const target of [INT4_MAX + 1, "15abc", 0]) {
    const result = await call(file, "PATCH", { params: { projectId: "15", sectionId: "4" }, body: { move_after_section_id: target } });
    assert.deepEqual([result.status, result.body.details], [400, { field: "move_after_section_id", code: "invalid_type" }]);
  }
});

test("the largest database id still reaches the board lookup", async () => {
  const ids = [];
  const prisma = { project: { findFirst: async ({ where }) => { ids.push(where.id); return null; } } };
  const result = await call(`${BOARD}/sections/operation.ts`, "GET", { params: { projectId: String(INT4_MAX) }, prisma });
  assert.deepEqual([result.status, ids], [404, [INT4_MAX]]);
});

test("archive, page and cursor ids above the database limit return 400", async () => {
  for (const projectId of [...TOO_BIG, ...MALFORMED, INT4_MAX + 1, null, true, [15]]) {
    const result = await call(`${OPS}/projects/archive/operation.ts`, "POST", { body: { project_id: projectId } });
    assert.equal(result.status, 400, String(projectId));
  }
  for (const id of [...TOO_BIG, "0"]) {
    for (const [name, field] of [["get", "id"], ["get", "page_id"], ["versions", "id"], ["versions", "page_id"]]) {
      const result = await call(`${OPS}/pages/${name}/operation.ts`, "GET", { query: `${field}=${id}` });
      assert.deepEqual([result.status, result.body.code, result.body.field], [400, "invalid_field", field]);
    }
    assert.equal((await call(`${OPS}/pages/archive/operation.ts`, "POST", { body: { id: Number(id) } })).status, 400);
  }
  for (const cursor of [...TOO_BIG, "15abc"]) {
    const result = await call(`${OPS}/projects/operation.ts`, "GET", { query: `cursor=${cursor}` });
    assert.deepEqual([result.status, result.body.code, result.body.field], [400, "invalid_field", "cursor"]);
  }
});

test("instructions mask database errors and keep caller mistakes readable", async () => {
  const file = `${BOARD}/instructions/operation.ts`;
  const params = { projectId: "15" };
  const fail = (error) => async () => { throw error; };
  for (const [method, body] of [["GET"], ["PUT", { custom_instruction: "x" }]]) {
    const masked = await call(file, method, { params, body, assertProjectAccess: fail(databaseError()) });
    assert.equal(masked.status, 500);
    assert.doesNotMatch(JSON.stringify(masked.body), /prisma|INT4/i);
    const denied = await call(file, method, { params, body, assertProjectAccess: fail(new Error("Project not found or access denied")) });
    assert.deepEqual([denied.status, denied.body.error], [403, "Project not found or access denied"]);
  }
  for (const body of ["{", { custom_instruction: 5 }]) assert.equal((await call(file, "PUT", { params, body })).status, 400);
});

test("skills refuse bad ids and mask database errors", async () => {
  const list = `${OPS}/skills/operation.ts`;
  const single = `${OPS}/skills/[skill_id]/operation.ts`;
  const failing = async () => { throw databaseError(); };
  const prisma = { aI_Skill: { findMany: failing, findFirst: failing } };
  for (const id of [...TOO_BIG, "15abc", "0", "-1"]) {
    const responses = [await call(list, "GET", { query: `project_id=${id}`, prisma }), await call(single, "GET", { params: { skill_id: id }, prisma })];
    assert.deepEqual(responses.map(({ status, body }) => [status, body.code]), [[400, "invalid_field"], [400, "invalid_field"]], id);
  }
  for (const response of [await call(list, "GET", { query: "project_id=15", prisma }), await call(single, "GET", { params: { skill_id: "15" }, prisma })]) {
    assert.equal(response.status, 500);
    assert.doesNotMatch(JSON.stringify(response.body), /prisma|INT4/i);
  }
});

test("the public spec advertises database limits for integers and the supported range for estimates", () => {
  const parameter = (path, name) => spec.paths[path].get.parameters.find((candidate) => candidate.name === name).schema;
  assert.equal(parameter("/api/mcp/skills", "project_id").maximum, INT4_MAX);
  assert.equal(parameter("/api/mcp/tasks", "task_id").maximum ?? INT4_MAX, INT4_MAX);
  assert.equal(parameter("/api/mcp/tasks/next", "limit").maximum, INT4_MAX);
  assert.equal(JSON.stringify(spec).includes(String(Number.MAX_SAFE_INTEGER)), false);
  const bodyOf = (path) => spec.paths[path].post.requestBody.content["application/json"].schema.properties;
  for (const { estimate } of [
    bodyOf("/api/mcp/tasks/create"), bodyOf("/api/mcp/tasks/update"), bodyOf("/api/mcp/teams/{teamId}/boards").tasks.items.properties,
  ]) assert.deepEqual([estimate.minimum, estimate.maximum], [0, 6]);
});

test("comment, board, view, page, time and form ids are refused before any database call", async () => {
  const load = (file) => loadModule(`src/${file}.ts`, stubs());
  const schemas = [
    [load("lib/mcp/registry/drafts").draftsUpdateOperation.restPath, "draft_id"], [load("lib/mcp/registry/custom-fields").customFieldsCreateOperation.restRequest, "project_id"],
    [load("app/api/mcp/ai/improve/schema").requestSchema, "project_id"], [load("lib/mcp/registry/inbox").inboxListIdsSchema, "project_id"], [load("lib/mcp/registry/inbox").inboxListIdsSchema, "task_id"],
  ];
  const { readEntryId } = load("lib/mcp/operations/time/helpers");
  const { rejectUnknownRouteQuery } = load("lib/mcp/routeQuery");
  for (const id of [...TOO_BIG, "0", "-1", "15abc", "2147483000abc"]) {
    for (const method of ["PATCH", "DELETE"]) assert.equal((await call(`${OPS}/comments/[comment_id]/operation.ts`, method, { params: { comment_id: id }, body: { text: "x" } })).status, 400, id);
    assert.equal((await call(`${BOARD}/operation.ts`, "PATCH", { params: { projectId: id }, body: { title: "x" } })).status, 400, id);
    assert.equal((await call(`${OPS}/view/operation.ts`, "POST", { body: { project_id: id, title: "x" } })).status, 400, id);
    assert.equal(readEntryId({ entry_id: id }).response.status, 400, id);
    assert.equal(rejectUnknownRouteQuery(new NextRequest(`https://app.hypertask.ai/api/mcp/inbox/list?task_id=${id}`)).status, 400, id);
    for (const [schema, field] of schemas) assert.ok(schema.safeParse({ [field]: id }).error.issues.some(({ path }) => path[0] === field), `${field} ${id}`);
  }
  assert.equal((await call(`${OPS}/pages/get/operation.ts`, "GET", { query: "id=%00" })).status, 400);
  for (const query of ["offset=-1", "offset=1x", "offset=2147483648", "limit=1x", "limit=2147483648"]) assert.equal((await call(`${OPS}/view/operation.ts`, "GET", { query })).status, 400, query);
  const masked = load("lib/mcp/views/viewRefusal").plainViewError(databaseError());
  assert.deepEqual([masked.status, await masked.json()], [500, { success: false, error: "Internal server error" }]);
});

test("no MCP schema accepts ids above the database limit", () => {
  const checkedDownstream = ["src/lib/mcp/registry/attachments.ts", "src/lib/mcp/registry/list-params.ts"];
  const files = ["src/app/api/mcp", "src/lib/mcp"].flatMap((folder) => fs.readdirSync(folder, { recursive: true }).map((name) => `${folder}/${name}`));
  const unbounded = [];
  for (const file of files.filter((name) => name.endsWith(".ts") && !checkedDownstream.includes(name))) {
    const visit = (node) => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === "positive") {
        let chain = node;
        while (ts.isPropertyAccessExpression(chain.parent) || (ts.isCallExpression(chain.parent) && chain.parent.expression === chain)) chain = chain.parent;
        if (![".max(", ".refine(", ".catch(", "z.int32("].some((bound) => chain.getText().includes(bound))) unbounded.push(`${file}: ${chain.getText()}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true));
  }
  assert.deepEqual(unbounded, []);
});

const isIdName = (name) => ["unique_index", "uniqueIndex"].includes(name) || name.endsWith("_id") || name.endsWith("Id");
const singular = (name) => (name.endsWith("s") ? name.slice(0, -1) : name);

function acceptsAnything(node) {
  if (!ts.isCallExpression(node) || node.expression.getText() !== "z.custom") return false;
  const [check] = node.arguments;
  return !check || (ts.isArrowFunction(check) && check.body.kind === ts.SyntaxKind.TrueKeyword);
}

function looseIdReads(source) {
  const tree = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  const contains = (node, matches) => matches(node) || Boolean(ts.forEachChild(node, (child) => contains(child, matches) || undefined));
  const walk = (node, visit) => { visit(node); ts.forEachChild(node, (child) => walk(child, visit)); };
  const looseHelpers = new Set(["uncheckedBodyValue"]);
  walk(tree, (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isArrowFunction(node.initializer) && contains(node.initializer, acceptsAnything)) looseHelpers.add(node.name.getText());
  });
  const isLooseSchema = (node) => acceptsAnything(node) || (ts.isIdentifier(node) && looseHelpers.has(node.text));
  const isParseInt = (node) => ts.isCallExpression(node) && ["parseInt", "Number.parseInt"].includes(node.expression.getText());
  const isQueryRead = (node) => ts.isIdentifier(node) && (node.text === "searchParams" || node.text.endsWith("Param"));
  const found = [];
  walk(tree, (node) => {
    if (ts.isPropertyAssignment(node) && isIdName(node.name.getText()) && contains(node.initializer, isLooseSchema)) found.push(node.name.getText());
    if (!ts.isVariableDeclaration(node) || !node.initializer || !isIdName(singular(node.name.getText()))) return;
    if (contains(node.initializer, isParseInt) && contains(node.initializer, isQueryRead)) found.push(node.name.getText());
  });
  return found;
}

test("the loose id guard recognizes unchecked body ids and parseInt query ids", () => {
  for (const [source, found] of [
    ["const uncheckedBodyValue = () => z.custom(() => true).optional(); z.object({ task_id: uncheckedBodyValue() });", ["task_id"]],
    ["const anything = () => z.custom().optional(); z.object({ project_id: anything(), title: anything() });", ["project_id"]],
    ["z.object({ unique_index: z.custom(() => true) });", ["unique_index"]],
    ["const taskIds = taskIdParam ? taskIdParam.split(',').map(id => parseInt(id.trim())) : null;", ["taskIds"]],
    ["const uniqueIndex = parseInt(searchParams.get('unique_index'));", ["uniqueIndex"]],
    ["z.object({ task_id: z.custom((value) => parseInt32Id(value) !== null) });", []],
    ["const depth = parseInt(searchParams.get('depth'));", []],
    ["const mentionIds = mentions.map((id) => parseInt(id, 10));", []],
  ]) assert.deepEqual(looseIdReads(source), found, source);
});

test("MCP routes never read ids through accept-anything schemas or parseInt", () => {
  const refusedByRouteWrapper = [`${OPS}/comments/operation.ts`, `${OPS}/tasks/search/operation.ts`];
  const files = ["src/app/api/mcp", "src/lib/mcp"].flatMap((folder) => fs.readdirSync(folder, { recursive: true }).map((name) => `${folder}/${name}`));
  const loose = files.filter((name) => name.endsWith(".ts") && looseIdReads(fs.readFileSync(name, "utf8")).length > 0);
  assert.deepEqual(loose.sort(), refusedByRouteWrapper);
});
