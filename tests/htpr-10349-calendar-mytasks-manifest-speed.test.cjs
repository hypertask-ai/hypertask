const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

test("getCalendarReadModel joins both project and task reads", async () => {
  const projectQueries = [];
  const taskQueries = [];
  const loaded = loadModule("src/utils/controllers/tasks/calendarReadModel.ts", {
    "@/lib/prisma": {
      default: {
        project: {
          findMany: async (query) => {
            projectQueries.push(query);
            return [];
          },
        },
        task: {
          findMany: async (query) => {
            taskQueries.push(query);
            return [];
          },
        },
      },
    },
    "./attachOpenBlockingTasks": { attachOpenBlockingTasks: async (tasks) => tasks },
    "./attachWaitingOnUsers": { attachWaitingOnUsers: async (tasks) => tasks },
  });
  await loaded.getCalendarReadModel({
    userId: 7,
    start: new Date("2026-01-01T00:00:00.000Z"),
    endExclusive: new Date("2026-02-01T00:00:00.000Z"),
  });
  assert.equal(projectQueries.length, 1);
  assert.equal(projectQueries[0].relationLoadStrategy, "join");
  assert.equal(taskQueries.length, 1);
  assert.equal(taskQueries[0].relationLoadStrategy, "join");
});

test("getMyTasks uses lightweight ids only when view metadata is off", async () => {
  const calls = [];
  const loaded = loadModule("src/utils/controllers/tasks/myTasks.ts", {
    "@/lib/prisma": {
      default: {
        task: { findMany: async () => [] },
        section: { findMany: async () => [] },
      },
    },
    "../projects/getAllMinimal": {
      default: async (...args) => {
        calls.push(args);
        return { json: [{ id: 1, title: "Board" }] };
      },
    },
  });
  await loaded.default(7, false, undefined, { throwOnError: true });
  await loaded.default(7, true, undefined, { throwOnError: true });
  assert.deepEqual(calls, [
    [7, "IdsAndTitles"],
    [7, "Calendar", true],
  ]);
});

test("manifest joins the project read and overlaps it with the flag check", async () => {
  let releaseProject;
  const projectGate = new Promise((resolve) => {
    releaseProject = resolve;
  });
  const projectQueries = [];
  let findFirstCalls = 0;
  let flagCalls = 0;
  const flag = "htpr-7975-column-work-limits";
  const loaded = loadModule(
    "src/lib/mcp/operations/projects/[projectId]/manifest/operation.ts",
    {
      "@/lib/prisma": {
        default: {
          project: {
            findFirst: (query) => {
              findFirstCalls += 1;
              projectQueries.push(query);
              return projectGate;
            },
          },
        },
      },
      "@/lib/flags": stubFlags({
        [flag]: (key) => {
          assert.equal(key, flag);
          flagCalls += 1;
          return false;
        },
      }),
      "@/lib/flags/definitions/htpr-7975-column-work-limits": {
        HTPR_7975_COLUMN_WORK_LIMITS_FLAG: flag,
      },
      "@/lib/mcp/routeWrapper": {
        wrapMcpRoute: (handler) => handler,
        checkMcpRouteRateLimit: async () => null,
        validateMcpRouteAuth: async () => ({ user: { id: 7 }, agentId: null, teamScope: null }),
      },
      "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
      "@/utils/controllers/projects/hygiene": { getBoardHygiene: async () => ({}) },
      "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
      "next/server": {
        NextRequest: class {},
        NextResponse: {
          json: (body, init) => ({
            status: init?.status ?? 200,
            json: async () => body,
          }),
        },
      },
    },
  );
  const pending = loaded.GET(
    { nextUrl: new URL("http://localhost/api/mcp/projects/15/manifest") },
    { params: Promise.resolve({ projectId: "15" }) },
  );
  for (let attempt = 0; attempt < 20 && !(findFirstCalls === 1 && flagCalls === 1); attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(findFirstCalls, 1);
  assert.equal(flagCalls, 1);
  assert.equal(projectQueries[0].relationLoadStrategy, "join");
  releaseProject(null);
  const response = await pending;
  assert.equal(response.status, 404);
  assert.equal((await response.json()).success, false);
});
