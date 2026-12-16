const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { load } = require("./task-route-loader.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const FLAG = "htpr-7745-builtin-board-skills";
const SCOPED = "htpr-7663-scoped-agent-skills";
const BUILT_IN_SLUGS = ["inbox-triage", "board-triage", "catch-me-up", "decisions", "write-a-ticket"];

function flags(on) {
  return {
    ...stubFlags({ [FLAG]: on, [SCOPED]: false }),
    HTPR_7663_SCOPED_AGENT_SKILLS_FLAG: SCOPED,
  };
}

function customSkill(slug, extra = {}) {
  return {
    id: 7, slug, name: slug, description: null, argumentHint: null, body: `${slug} body`, sourceUrl: null,
    enabled: true, projectId: 15, userId: null, createdById: 1, createdAt: new Date(0), updatedAt: new Date(0), ...extra,
  };
}

function harness({ on, rows = [customSkill("review")] }) {
  const base = {
    "@/lib/prisma": { default: { aI_Skill: { findMany: async (query) => rows.filter((row) => query?.where?.enabled === undefined || row.enabled === query.where.enabled) } } },
    "@/app/api/ai/_lib/editorAi": { getCurrentUserFromCookies: async () => ({ id: 985 }) },
    "@/app/api/ai/_lib/customInstructions": {
      assertProjectAccess: async () => {},
      withScopedProjectWrite: async (_scope, _projectId, write) => write(),
      ProjectAccessError: class extends Error {},
    },
    "@/app/api/ai/_lib/skillAccess": {
      assertSkillScopeAccess: async () => ({}), skillErrorResponse: (error) => ({ error: error.message }),
    },
    "@/app/api/ai/_lib/skillMarkdown": {
      SkillValidationError: class extends Error {}, MAX_SKILL_BODY_BYTES: 65536, parseSkillMarkdown: () => ({}), slugifySkill: (value) => value,
    },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/lib/flags": flags(on),
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: async () => true },
    "@/lib/ai/tools/execution": { withToolErrors: (run) => run },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (value) => value },
    "@/lib/api/refusal": { RefusalError: class extends Error {}, refusalOf: () => null, refusalResponse: () => null },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => (request) => handler(request),
      validateMcpRouteAuth: async () => ({ user: { id: 985 }, agentId: null, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => null },
    ai: { tool: (definition) => definition },
  };
  const api = load("src/app/api/ai/skills/route.ts", base);
  const mcp = load("src/lib/mcp/operations/skills/operation.ts", base);
  const tool = load("src/lib/ai/tools/listSkills.ts", base)
    .createListSkillsTool({ user: { id: 985 }, actingAgentId: null, teamScope: null, sendStatus: () => {} })
    .hypertask_list_skills;
  const { resolveSkills } = load("src/app/api/ai/_lib/skills.ts", {
    ...base,
    "./skillAccess": base["@/app/api/ai/_lib/skillAccess"],
  });
  return {
    list: async () => {
      const apiResponse = await api.GET(new NextRequest("https://app.hypertask.ai/api/ai/skills?projectId=15"));
      assert.equal(apiResponse.status, 200);
      const mcpResponse = await mcp.GET(new NextRequest("https://app.hypertask.ai/api/mcp/skills?project_id=15"));
      assert.equal(mcpResponse.status, 200);
      const chat = await tool.execute({ project_id: 15 });
      const mcpBody = await mcpResponse.json();
      assert.equal(mcpBody.total, mcpBody.skills.length);
      return {
        api: (await apiResponse.json()).skills,
        mcp: mcpBody.skills,
        chat: chat.skills,
      };
    },
    resolveSkills,
  };
}

test("flag off returns no built-in skills from the API, MCP, listSkills or resolveSkills", async () => {
  const h = harness({ on: false });
  const { api, mcp, chat } = await h.list();
  for (const skills of [api, mcp, chat]) {
    assert.deepEqual(skills.map((skill) => skill.slug), ["review"]);
    assert.equal(skills.some((skill) => skill.builtIn), false);
  }
  const resolved = await h.resolveSkills("/inbox-triage sort this", { userId: 985, projectId: 15 }, async () => []);
  assert.equal(resolved.cleanedText, "/inbox-triage sort this");
  assert.deepEqual(resolved.skills, []);
});

test("flag on lists all five built-in skills in the API, MCP and listSkills", async () => {
  const h = harness({ on: true });
  const { api, mcp, chat } = await h.list();
  for (const skills of [api, mcp, chat]) {
    assert.deepEqual(skills.map((skill) => skill.slug), ["review", ...BUILT_IN_SLUGS]);
    assert.ok(skills.filter((skill) => skill.builtIn).every((skill) => typeof skill.version === "number"));
  }
  assert.equal(chat.length, 6);
});

test("flag on resolves built-in skills by slash until a custom skill owns the slug", async () => {
  const h = harness({ on: true });
  const text = BUILT_IN_SLUGS.map((slug) => `/${slug}`).join(" ");
  const resolved = await h.resolveSkills(text, { userId: 985, projectId: 15 }, async () => []);
  assert.deepEqual(resolved.skills.map((skill) => skill.slug), BUILT_IN_SLUGS);
  assert.match(resolved.systemPromptAddition, /built-in board skill/);
  assert.equal(resolved.cleanedText, "");

  const custom = customSkill("inbox-triage", { name: "My triage", body: "custom triage rules" });
  const overridden = await h.resolveSkills("/inbox-triage sort", { userId: 985, projectId: 15 }, async () => [custom]);
  assert.deepEqual(overridden.skills.map((skill) => skill.name), ["My triage"]);
  assert.match(overridden.systemPromptAddition, /custom triage rules/);
  assert.doesNotMatch(overridden.systemPromptAddition, /built-in board skill/);

  const disabled = { ...custom, enabled: false };
  const blocked = await h.resolveSkills("/inbox-triage sort", { userId: 985, projectId: 15 }, async () => [disabled]);
  assert.deepEqual(blocked.skills, []);
  assert.equal(blocked.cleanedText, "/inbox-triage sort");
});

test("a board skill with a built-in slug overrides or disables it in every list", async () => {
  const rows = [customSkill("inbox-triage", { name: "Board triage rule", enabled: false })];
  const h = harness({ on: true, rows });
  const { api, mcp, chat } = await h.list();
  for (const skills of [api, mcp, chat]) {
    const slugged = skills.filter((skill) => skill.slug === "inbox-triage");
    assert.equal(slugged.length, 1);
    assert.equal(slugged[0].builtIn, undefined);
    assert.equal(slugged[0].name, "Board triage rule");
    assert.deepEqual(skills.filter((skill) => skill.builtIn).map((skill) => skill.slug), BUILT_IN_SLUGS.slice(1));
  }
});

test("an enabled personal skill resolves when a disabled board skill shares its slug", async () => {
  const h = harness({ on: false, rows: [customSkill("review", { id: 7, enabled: false, projectId: 15, userId: null }), customSkill("review", { id: 8, enabled: true, projectId: null, userId: 985 })] });
  const resolved = await h.resolveSkills("/review Audit", { userId: 985, projectId: 15 });
  assert.deepEqual(resolved.skills.map((skill) => skill.id), [8]);
});
