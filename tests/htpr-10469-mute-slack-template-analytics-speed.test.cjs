const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { NextRequest } = require("next/server");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const slackMocks = (overrides = {}) => ({
  "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
  "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
  "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 9 }) },
  "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: async () => true },
  "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  "@/utils/controllers/projects/getAllMinimal": { extraMinimalProjectWhere: () => ({}) },
  ...overrides,
});

test("project mute GET overlaps project access and mute lookup and returns 404 when project is null", async () => {
  const started = [];
  const projectGate = deferred();
  const muteGate = deferred();
  const route = loadModule("src/app/api/notifications/project-mute/route.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/lib/prisma": {
      default: {
        project: { findFirst: async () => { started.push("project"); return projectGate.promise; } },
        projectMute: { findUnique: async () => { started.push("mute"); return muteGate.promise; } },
      },
    },
  });
  const pending = route.GET(new NextRequest("https://app.hypertask.ai/api/notifications/project-mute?projectId=15"));
  await settle();
  assert.deepEqual(started.sort(), ["mute", "project"]);
  projectGate.resolve(null);
  muteGate.resolve({ id: 1 });
  const response = await pending;
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Board not found or access denied" });
});

test("slack install GET overlaps membership and installation reads and returns 403 when membership is false", async () => {
  const started = [];
  const membershipGate = deferred();
  const installGate = deferred();
  const route = loadModule("src/app/api/slack/installation/route.ts", slackMocks({
    "@/utils/controllers/teams/hasTeamMembershipAccess": {
      hasTeamMembershipAccess: async () => { started.push("membership"); return membershipGate.promise; },
    },
    "@/lib/prisma": {
      default: { slackInstall: { findUnique: async () => { started.push("install"); return installGate.promise; } } },
    },
  }));
  const pending = route.GET(new NextRequest("https://app.hypertask.ai/api/slack/installation?teamId=team"));
  await settle();
  assert.deepEqual(started.sort(), ["install", "membership"]);
  membershipGate.resolve(false);
  installGate.resolve({ defaultProjectId: null, slackTeamId: "S", slackTeamName: "N" });
  const response = await pending;
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Team access denied" });
});

test("slack install PATCH updates and returns the installation with one $queryRaw RETURNING call", async () => {
  const queries = [];
  let findUniqueCalls = 0;
  const route = loadModule("src/app/api/slack/installation/route.ts", slackMocks({
    "@/lib/prisma": {
      default: {
        $queryRaw: async (strings, ...values) => {
          queries.push({ sql: strings.join("?"), values });
          return [{ defaultProjectId: null, slackTeamId: "S", slackTeamName: "N" }];
        },
        slackInstall: { findUnique: async () => { findUniqueCalls += 1; return null; } },
      },
    },
  }));
  const response = await route.PATCH(new NextRequest("https://app.hypertask.ai/api/slack/installation", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ teamId: "team", defaultProjectId: null }),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { install: { defaultProjectId: null, slackTeamId: "S", slackTeamName: "N" } });
  assert.equal(queries.length, 1);
  assert.match(queries[0].sql, /RETURNING "defaultProjectId", "slackTeamId", "slackTeamName"/);
  assert.equal(findUniqueCalls, 0);
});

test("task template POST joins task relations", async () => {
  let findArgs;
  const route = loadModule("src/app/api/task-templates/route.ts", {
      "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 42 }) },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/taskTemplatePrefill": { findTaskTemplateTargetSection: () => null, taskTemplateSectionWhere: () => ({}) },
    "@/lib/api/bodySchemas": {
      taskTemplateSaveSchema: { safeParse: () => ({ success: true, data: { taskId: 5, name: "Template" } }) },
      taskTemplateDeleteSchema: {},
    },
    "@/lib/prisma": {
      default: {
        task: {
          findFirst: async (args) => {
            findArgs = args;
            return { projectId: 15, title: "Title", description_: null, priority: null, estimate: null, taskLabels: [] };
          },
        },
        taskTemplate: { create: async (args) => ({ id: 1, name: args.data.name }) },
      },
    },
  });
  const response = await route.POST(new NextRequest("https://app.hypertask.ai/api/task-templates", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  }));
  assert.equal(response.status, 200);
  assert.equal(findArgs.relationLoadStrategy, "join");
});

test("mcp agent analytics GET joins project relations", async () => {
  let projectArgs;
  const route = loadModule("src/app/api/mcp/agents/analytics/route.ts", {
      "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 1 }, agentId: null, teamScope: null }),
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/doneColumns": { doneColumnTitles: () => [], isDoneColumn: () => false },
    "@/lib/mcp/boards/columnRole": { columnRole: () => "todo" },
    "@/lib/prisma": {
      default: {
        project: { findFirst: async (args) => { projectArgs = args; return { id: 15, section: [] }; } },
        task: { groupBy: async () => [] },
        agent: { findMany: async () => [] },
      },
    },
  });
  const response = await route.GET(new NextRequest("https://app.hypertask.ai/api/mcp/agents/analytics?project_id=15"));
  assert.equal(response.status, 200);
  assert.equal(projectArgs.relationLoadStrategy, "join");
});
