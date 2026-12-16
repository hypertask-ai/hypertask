const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function response() {
  let status;
  let body;
  return {
    res: {
      status(value) { status = value; return this; },
      json(value) { body = value; return this; },
    },
    result: () => ({ status, body }),
  };
}

test("getAllForAssignees joins member relations and authorizes before agent lookup", async () => {
  const queries = { project: [], member: [] };
  let ownerMembers = { id: 15, members: [] };
  const loaded = loadModule("src/pages/api/members/getAllForAssignees.ts", {
    "@/lib/prisma": {
      default: {
        project: { findFirst: async (query) => { queries.project.push(query); return ownerMembers; } },
        member: { findMany: async (query) => { queries.member.push(query); return [{ agent: { id: "agent-1" } }]; } },
      },
    },
    "@/lib/agents/publicAgent": { publicAgentSelect: {} },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({ ownerId: 7 }) },
  });

  const ok = response();
  await loaded.default({ method: "GET", headers: {}, query: { projectId: "15" } }, ok.res);
  assert.equal(ok.result().status, 200);
  assert.deepEqual(ok.result().body.boardAgents, [{ id: "agent-1" }]);
  assert.equal(queries.project.length, 1);
  assert.equal(queries.project[0].relationLoadStrategy, "join");
  assert.equal(queries.member.length, 1);
  assert.equal(queries.member[0].relationLoadStrategy, "join");

  ownerMembers = null;
  const denied = response();
  await loaded.default({ method: "GET", headers: {}, query: { projectId: "15" } }, denied.res);
  assert.equal(denied.result().status, 404);
  assert.equal(queries.member.length, 1);
});

test("sectionGetProjectSections joins project relations and loads subtask preference concurrently", async () => {
  const queries = [];
  let preferenceStarted = false;
  let preferenceObservedDuringRead = false;
  const loaded = loadModule("src/utils/controllers/section/getProjectSections.ts", {
    "@/lib/prisma": {
      default: {
        project: {
          findFirst: async (query) => {
            queries.push(query);
            await Promise.resolve();
            preferenceObservedDuringRead = preferenceStarted;
            return null;
          },
        },
        section: { findMany: async () => [] },
      },
    },
    "@/lib/savedViews/boardDefaultSubtasks": {
      boardDefaultShowsSubtasks: async () => {
        preferenceStarted = true;
        return false;
      },
    },
    "@/utils/controllers/projects/getAllIncludes": { savedViewBoardAccessWhere: () => ({}) },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeProjectBoardFilters: (project) => project },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getViewFromProject: () => undefined },
    "./moveToColumnSections": { resolveMoveToColumnSections: () => [] },
  });

  const result = await loaded.default(17, 42);
  assert.deepEqual(result, { status: 404, json: { message: "Project not found" } });
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
  assert.equal(preferenceObservedDuringRead, true);
});
