const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadTimeTracking(prisma) {
  return loadModule("src/lib/timeTracking.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/timeDuration": { elapsedSeconds: () => 0, resumedStartedAt: () => null },
    "@/lib/realtime/server": { broadcastTimeChange: async () => {} },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/timeManualEntry": { manualEntryTimes: () => ({ startedAt: new Date(), endedAt: new Date() }) },
    "@/utils/controllers/projects/isProjectAdmin": { default: async () => true },
    "@/lib/timeEntryWriter": {
      createTimeEntryOnActiveBoard: async () => {},
      deleteTimeEntryOnActiveBoard: async () => {},
      pauseTimerOnActiveBoard: async () => {},
      resumeTimerOnActiveBoard: async () => {},
      startTimerOnActiveBoard: async () => {},
      stopTimerOnAccessibleBoard: async () => {},
      TimeTrackingDisabledError: class extends Error {},
      updateTimeEntryOnActiveBoard: async () => {},
    },
  });
}

test("boardTimeSummary joins the running entries relation", async () => {
  let query;
  const prisma = {
    project: { findFirst: async () => ({ showTimeTotals: false, timeTrackingEnabled: true }) },
    timeEntry: {
      findMany: async (received) => {
        query = received;
        return [{ taskId: 1, startedAt: new Date(), pausedAt: null, user: { displayName: "Ada" } }];
      },
    },
  };
  const loaded = loadTimeTracking(prisma);
  const summary = await loaded.boardTimeSummary(7, 15);
  assert.equal(query.relationLoadStrategy, "join");
  assert.deepEqual(query.select.user, { select: { displayName: true } });
  assert.equal(summary.entries.length, 1);
});

test("listRunning joins the task and project relations", async () => {
  let query;
  const prisma = {
    timeEntry: {
      findMany: async (received) => {
        query = received;
        return [];
      },
    },
  };
  const loaded = loadTimeTracking(prisma);
  assert.deepEqual(await loaded.listRunning(7), []);
  assert.equal(query.relationLoadStrategy, "join");
  assert.ok(query.include.task.select.project);
});

test("listEntries joins the user relation", async () => {
  let query;
  const prisma = {
    task: { findFirst: async () => ({ id: 5, projectId: 15 }) },
    timeEntry: {
      findMany: async (received) => {
        query = received;
        return [{ id: 1, user: { displayName: "Ada" } }];
      },
    },
  };
  const loaded = loadTimeTracking(prisma);
  const result = await loaded.listEntries(7, 5);
  assert.equal(query.relationLoadStrategy, "join");
  assert.deepEqual(query.include.user, { select: { displayName: true } });
  assert.equal(result.entries[0].userName, "Ada");
});
