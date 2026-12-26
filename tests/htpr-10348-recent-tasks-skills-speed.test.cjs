const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

const slimUserSelect = {
  id: true,
  displayName: true,
  photoURL: true,
  email: true,
};

function loadRecentTasks(deps) {
  return loadModule("src/utils/controllers/tasks/recentTasks.ts", {
    "@/lib/prisma": { default: deps.prisma },
    "@/lib/agents/publicAgent": { publicAgentSelect: { id: true, name: true } },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "../projects/getAllMinimal": { default: deps.getAllMinimal },
    "@/models/model": {},
    "@/lib/configs/allTasks.config": { DEFAULT_ALL_TASKS_DATE_RANGE: "all" },
    "./recentTasksGrouping": {
      RECENT_TASKS_ALL_LIMIT: 10,
      RECENT_TASKS_PER_PROJECT_LIMIT: 5,
      groupRecentTasksByDueDate: () => ({ tasksByDueDate: {}, tabs: [] }),
      groupRecentTasksByProject: () => ({ tasksByProject: {}, tabs: [] }),
    },
  }).default;
}

test("getAllMinimal IdsAndTitles selects only id and title", async () => {
  const calls = { findMany: null };
  const prisma = {
    project: {
      findMany: async (args) => {
        calls.findMany = args;
        return [{ id: 7, title: "Board" }];
      },
    },
  };
  const getAllMinimal = loadModule("src/utils/controllers/projects/getAllMinimal.ts", {
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/ai/teamBillingSnapshotSelect": { teamBillingSnapshotSelect: {} },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {
      sanitizeProjectBoardFilters: (project) => project,
    },
    "@prisma/client": { Prisma: {} },
  }).default;

  const result = await getAllMinimal(7, "IdsAndTitles");

  assert.equal(result.status, 200);
  assert.deepEqual(result.json, [{ id: 7, title: "Board" }]);
  assert.deepEqual(calls.findMany.select, { id: true, title: true });
  assert.equal(calls.findMany.select.owner, undefined);
  assert.equal(calls.findMany.select.members, undefined);
  assert.equal(calls.findMany.select.labels, undefined);
  assert.equal(calls.findMany.select._count, undefined);
  assert.deepEqual(calls.findMany.orderBy, { id: "asc" });
  assert.equal(calls.findMany.relationLoadStrategy, undefined);
});

test("getRecentTasks All and DueDate request IdsAndTitles and slim projections", async () => {
  for (const mode of ["All", "DueDate"]) {
    const minimalCalls = [];
    const taskCalls = [];
    const getAllMinimal = async (...args) => {
      minimalCalls.push(args);
      return { status: 200, json: [{ id: 11, title: "Board" }] };
    };
    const prisma = {
      task: {
        findMany: async (args) => {
          taskCalls.push(args);
          return [];
        },
      },
    };
    const getRecentTasks = loadRecentTasks({ prisma, getAllMinimal });

    await getRecentTasks(7, mode);

    assert.deepEqual(minimalCalls, [[7, "IdsAndTitles"]]);
    assert.ok(taskCalls.length > 0);
    for (const call of taskCalls) {
      assert.notEqual(call.include.user, true);
      assert.deepEqual(call.include.user.select, slimUserSelect);
      assert.deepEqual(call.include.description_, { select: { content: true } });
    }
  }
});

test("getRecentTasks Calendar requests Calendar and slim assignee user select", async () => {
  const minimalCalls = [];
  const taskCalls = [];
  const publicAgentSelect = { id: true, name: true, photoURL: true };
  const getAllMinimal = async (...args) => {
    minimalCalls.push(args);
    return { status: 200, json: [{ id: 11, title: "Board" }] };
  };
  const prisma = {
    task: {
      findMany: async (args) => {
        taskCalls.push(args);
        return [];
      },
    },
  };
  const getRecentTasks = loadModule("src/utils/controllers/tasks/recentTasks.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/agents/publicAgent": { publicAgentSelect },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "../projects/getAllMinimal": { default: getAllMinimal },
    "@/models/model": {},
    "@/lib/configs/allTasks.config": { DEFAULT_ALL_TASKS_DATE_RANGE: "all" },
    "./recentTasksGrouping": {
      RECENT_TASKS_ALL_LIMIT: 10,
      RECENT_TASKS_PER_PROJECT_LIMIT: 5,
      groupRecentTasksByDueDate: () => ({ tasksByDueDate: {}, tabs: [] }),
      groupRecentTasksByProject: () => ({ tasksByProject: {}, tabs: [] }),
    },
  }).default;

  const result = await getRecentTasks(7, "Calendar");

  assert.deepEqual(minimalCalls, [[7, "Calendar"]]);
  assert.equal(taskCalls.length, 1);
  assert.notEqual(taskCalls[0].include.assignees.include.user, true);
  assert.deepEqual(taskCalls[0].include.assignees.include.user.select, slimUserSelect);
  assert.equal(taskCalls[0].include.assignees.include.agent.select, publicAgentSelect);
  assert.deepEqual(result.tabs, [{ id: 11, title: "Board" }]);
});

const skillsRequest = () => ({ nextUrl: { searchParams: new URLSearchParams("project_id=15") } });

test("skills GET starts project access and skill query concurrently", async () => {
  const started = [];
  const accessGate = deferred();
  const skillsGate = deferred();
  const RefusalError = class extends Error {
    constructor(refusal) {
      super(refusal.message);
      this.refusal = refusal;
    }
  };
  const route = loadModule("src/lib/mcp/operations/skills/operation.ts", {
    "next/server": {
      NextRequest: class {},
      NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) },
    },
    "@/lib/api/refusal": {
      RefusalError,
      refusalOf: (error) => (error && error.refusal ? error.refusal : null),
      refusalResponse: (refusal) => ({ body: { success: false, error: refusal.message }, status: refusal.status }),
    },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({
        user: { id: 7 },
        agentId: null,
        teamScope: null,
      }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => ({ body: { success: false }, status: 401 }) },
    "@/app/api/ai/_lib/customInstructions": {
      assertProjectAccess: async () => {
        started.push("access");
        return accessGate.promise;
      },
      withScopedProjectWrite: async () => null,
    },
    "@/app/api/ai/_lib/skillAccess": {
      assertSkillScopeAccess: async () => ({}),
      skillErrorResponse: () => ({ body: { success: false }, status: 500 }),
    },
    "@/app/api/ai/_lib/skillMarkdown": {
      MAX_SKILL_BODY_BYTES: 65536,
      parseSkillMarkdown: () => ({}),
      slugifySkill: (value) => value,
    },
    "@/lib/prisma": {
      default: {
        aI_Skill: {
          findMany: async () => {
            started.push("skills");
            return skillsGate.promise;
          },
        },
      },
    },
    "@/lib/flags": stubFlags({}),
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });

  const pending = route.GET(skillsRequest());
  await settle();
  assert.deepEqual([...started].sort(), ["access", "skills"]);

  accessGate.resolve();
  skillsGate.resolve([{ id: 1, name: "Review", enabled: true }]);

  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.body.total, response.body.skills.length);
  assert.deepEqual(response.body.skills.filter((skill) => !skill.builtIn), [
    { id: 1, name: "Review", enabled: true, status: "enabled" },
  ]);
});

test("skills GET returns refusal status when project access rejects", async () => {
  const started = [];
  const accessGate = deferred();
  const skillsGate = deferred();
  const RefusalError = class extends Error {
    constructor(refusal) {
      super(refusal.message);
      this.refusal = refusal;
    }
  };
  const route = loadModule("src/lib/mcp/operations/skills/operation.ts", {
    "next/server": {
      NextRequest: class {},
      NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) },
    },
    "@/lib/api/refusal": {
      RefusalError,
      refusalOf: (error) => (error && error.refusal ? error.refusal : null),
      refusalResponse: (refusal) => ({ body: { success: false, error: refusal.message }, status: refusal.status }),
    },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      validateMcpRouteAuth: async () => ({
        user: { id: 7 },
        agentId: null,
        teamScope: null,
      }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/lib/mcp/auth": { createUnauthorizedResponse: () => ({ body: { success: false }, status: 401 }) },
    "@/app/api/ai/_lib/customInstructions": {
      assertProjectAccess: async () => {
        started.push("access");
        return accessGate.promise;
      },
      withScopedProjectWrite: async () => null,
    },
    "@/app/api/ai/_lib/skillAccess": {
      assertSkillScopeAccess: async () => ({}),
      skillErrorResponse: () => ({ body: { success: false }, status: 500 }),
    },
    "@/app/api/ai/_lib/skillMarkdown": {
      MAX_SKILL_BODY_BYTES: 65536,
      parseSkillMarkdown: () => ({}),
      slugifySkill: (value) => value,
    },
    "@/lib/prisma": {
      default: {
        aI_Skill: {
          findMany: async () => {
            started.push("skills");
            return skillsGate.promise;
          },
        },
      },
    },
    "@/lib/flags": stubFlags({}),
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });

  const pending = route.GET(skillsRequest());
  await settle();
  assert.deepEqual([...started].sort(), ["access", "skills"]);

  accessGate.reject(new RefusalError({ status: 403, reason: "forbidden", message: "Forbidden" }));
  skillsGate.resolve([{ id: 1, name: "Secret", enabled: true }]);

  const response = await pending;
  assert.equal(response.status, 403);
  assert.deepEqual(response.body, { success: false, error: "Forbidden" });
});
