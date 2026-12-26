const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { stubFlags } = require("./helpers/flags.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const options = { cache: new Map() };
const skills = loadModule("src/lib/mcp/registry/skills.ts", {}, options);
const skillTools = loadModule("src/lib/mcp-server/validations/skill.validation.ts", {}, options);

async function callSkills(file, method, { query = "", body, stubs, skillId } = {}) {
  const writes = [];
  const save = async ({ data }) => { writes.push(data); return { id: 3, ...data }; };
  const operation = loadModule(`src/lib/mcp/operations/skills${file}/operation.ts`, {
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => Response.json({}, { status: 401 }) },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/flags": stubFlags({}),
    "@/lib/prisma": { __esModule: true, default: { aI_Skill: { findMany: async () => [{ id: 3, slug: "review", enabled: true }], create: save, update: save } } },
    "@/app/api/ai/_lib/customInstructions": { assertProjectAccess: async () => {}, withScopedProjectWrite: async () => assert.fail("unscoped callers write directly") },
    "@/app/api/ai/_lib/skillAccess": {
      assertSkillScopeAccess: async (userId, scope, projectId) => (scope === "user" ? { userId, projectId: null } : { userId: null, projectId }),
      getAccessibleSkill: async (_userId, id) => ({ id, slug: "review", enabled: true }),
      skillErrorResponse: (error) => Response.json({ error: error.message }, { status: 400 }),
    },
    "@/app/api/ai/_lib/skillImport": { importSkillsFromGitHub: async () => [{ slug: "review" }] },
    "@/lib/ai/builtinBoardSkills": { builtInBoardSkillsEnabled: async () => false, visibleBuiltInBoardSkills: () => [] },
    ...stubs,
  });
  const request = new NextRequest(`http://localhost/api/mcp/skills?${query}`, { method, body: body && JSON.stringify(body) });
  const response = await operation[method](request, { params: Promise.resolve({ skill_id: skillId }) });
  return { status: response.status, body: await response.json(), writes };
}

test("MCP tools use the registry request schemas", () => {
  for (const [schema, operation] of [
    [skillTools.ListSkillsInputSchema, skills.skillsListOperation],
    [skillTools.GetSkillInputSchema, skills.skillsGetOperation],
    [skillTools.getCreateSkillBaseSchema(), skills.skillsCreateOperation],
    [skillTools.getUpdateSkillBaseSchema(), skills.skillsUpdateOperation],
    [skillTools.DeleteSkillInputSchema, skills.skillsDeleteOperation],
    [skillTools.getImportSkillsBaseSchema(), skills.skillsImportOperation],
  ]) assert.equal(schema, operation.request, `${operation.method} ${operation.path}`);
});

test("REST and MCP share the same field schemas", () => {
  for (const [operation, field] of [
    [skills.skillsListOperation, "project_id"],
    [skills.skillsGetOperation, "skill_id"],
    [skills.skillsCreateOperation, "scope"],
    [skills.skillsUpdateOperation, "enabled"],
  ]) assert.equal(operation.restRequest.shape[field], operation.request.shape[field], field);
});

test("REST list handler reads the registry", async () => {
  const { skillsListOperation } = skills;
  const never = skillsListOperation.request.shape.project_id.refine(() => false, "swapped");
  const swapped = { ...skillsListOperation, restRequest: skillsListOperation.restRequest.extend({ project_id: never }) };
  const stubs = { "@/lib/mcp/registry/skills": { ...skills, skillsListOperation: swapped } };
  assert.equal((await callSkills("", "GET", { query: "project_id=15" })).status, 200);
  assert.equal((await callSkills("", "GET", { query: "project_id=15", stubs })).status, 400);
});

test("legacy skill inputs still work", async () => {
  for (const query of ["", "project_id="]) {
    const { status, body } = await callSkills("", "GET", { query });
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(skills.skillsListOperation.response.parse(body), body);
  }
  const created = await callSkills("", "POST", { body: { name: " Review ", slug: "", body: "Do it", description: null, unknown: 1 } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual([created.writes[0].name, created.writes[0].slug, created.writes[0].enabled], ["Review", "review", true]);

  const updated = await callSkills("/[skill_id]", "PATCH", { skillId: "3", body: { description: null, enabled: false } });
  assert.deepEqual(updated.writes, [{ description: null, enabled: false }]);

  const preview = await callSkills("/import", "POST", { body: { url: "https://github.com/a/b", scope: "project", project_id: "15", dry_run: true, slugs: [] } });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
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
