const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("getAllMinimal joins relations in every mode", async () => {
  const records = [];
  const loaded = loadModule("src/utils/controllers/projects/getAllMinimal.ts", {
    "@/lib/prisma": {
      default: {
        project: {
          findMany: async (query) => {
            records.push(query);
            return [];
          },
        },
      },
    },
    "@/utils/controllers/projects/getAllIncludes": {
      getProjectWhere: () => ({ ownerId: 7 }),
    },
    "@/lib/ai/teamBillingSnapshotSelect": { teamBillingSnapshotSelect: {} },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {
      sanitizeProjectBoardFilters: (project) => project,
    },
  });
  for (const mode of ["ExtraMinimal", "Calendar", undefined]) {
    await loaded.default(7, mode);
  }
  assert.equal(records.length, 3);
  for (const query of records) {
    assert.equal(query.relationLoadStrategy, "join");
  }
});

test("getMyTasks joins relations on its main task read", async () => {
  const records = [];
  const loaded = loadModule("src/utils/controllers/tasks/myTasks.ts", {
    "@/lib/prisma": {
      default: {
        task: {
          findMany: async (query) => {
            records.push(query);
            return [];
          },
        },
        section: { findMany: async () => [] },
      },
    },
    "../projects/getAllMinimal": {
      default: async () => ({ json: [{ id: 1 }] }),
    },
  });
  await loaded.default(7, false, undefined, { throwOnError: true });
  assert.equal(records.length, 1);
  assert.equal(records[0].relationLoadStrategy, "join");
});

test("getMyTasksOverdueCounts joins relations only on the overdue task read", async () => {
  const calls = { projectFindMany: [], taskFindMany: [] };
  const loaded = loadModule("src/utils/controllers/tasks/myTasksOverdueCounts.ts", {
    "@/lib/prisma": {
      default: {
        project: {
          findMany: async (query) => {
            calls.projectFindMany.push(query);
            return [{ id: 1 }];
          },
        },
        task: {
          findMany: async (query) => {
            calls.taskFindMany.push(query);
            return [];
          },
        },
      },
    },
    "@/lib/timeTracking": { listRunning: async () => [] },
    "../projects/getAllMinimal": {
      extraMinimalProjectWhere: (userId) => ({ ownerId: userId }),
    },
  });
  const result = await loaded.getMyTasksOverdueCounts({
    userId: 7,
    views: [{ id: 10 }],
    snoozeEnabled: false,
    applyFilterSettings: true,
  });
  assert.deepEqual(result, { all: 0, byViewId: { 10: 0 } });
  assert.equal(calls.taskFindMany.length, 1);
  assert.equal(calls.taskFindMany[0].relationLoadStrategy, "join");
  assert.equal(calls.projectFindMany[0].relationLoadStrategy, undefined);
});
