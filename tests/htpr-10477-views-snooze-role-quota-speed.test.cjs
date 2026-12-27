const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

test("HTPR-10477: appendSectionToAllViews loads fallback columns once and updates views in parallel", async () => {
  let sectionCalls = 0;
  const started = [];
  const resolvers = [];
  const prisma = {
    $transaction: async (run) => run(prisma),
    $queryRaw: async () => [],
    section: {
      findMany: async () => {
        sectionCalls += 1;
        return [{ id: 1, section_title: "Backlog", ranking: "A1" }];
      },
    },
    view: {
      findMany: async () => [
        { id: "a", board_columns_view: [] },
        { id: "b", board_columns_view: null },
      ],
      update: ({ where }) => {
        started.push(where.id);
        return new Promise((resolve) => resolvers.push(resolve));
      },
    },
  };
  const helpers = loadModule("src/utils/controllers/section/viewHelpers.ts", {
    "@/lib/prisma": { default: prisma },
  });
  const pending = helpers.appendSectionToAllViews(15, {
    id: 2,
    section_title: "Doing",
    ranking: "A2",
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sectionCalls, 1);
  assert.deepEqual(started, ["a", "b"]);
  resolvers.forEach((resolve) => resolve());
  await pending;
});

function snoozeHarness(taskResult, accessResult) {
  const taskGate = deferred();
  const accessGate = deferred();
  const started = [];
  const set = loadModule("src/utils/controllers/tasks/myTasksSnooze.ts", {
    "@/lib/prisma": {
      default: {
        assignees: { findFirst: async () => ({ id: 5, taskId: 99 }) },
        task: {
          findFirst: () => {
            started.push("task");
            return taskGate.promise;
          },
        },
      },
    },
    "@/utils/controllers/tasks/assertTaskAccess": {
      userCanAccessTask: () => {
        started.push("access");
        return accessGate.promise;
      },
    },
    "@/lib/taskCardActions/writeLocks": { withTaskInboxWriteLock: async () => { throw new Error("unexpected write"); } },
    "@/utils/controllers/reminders/revision": { nextReminderRevision: () => new Date() },
    "@/utils/controllers/reminders/inboxReminderJobs": {},
  }).setMyTasksSnooze;
  return { set, taskGate, accessGate, started, taskResult, accessResult };
}

test("HTPR-10477: setMyTasksSnooze overlaps task lookup and access check and keeps 404 before 403", async () => {
  const h = snoozeHarness(null, false);
  const pending = h.set({ userId: 7, assignmentId: 5, snoozeUntil: null });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.started, ["task", "access"]);
  h.taskGate.resolve(null);
  h.accessGate.resolve(false);
  assert.deepEqual(await pending, { ok: false, status: 404, error: "Task not found" });

  const forbidden = snoozeHarness({ id: 99, projectId: 15 }, false);
  const second = forbidden.set({ userId: 7, assignmentId: 5, snoozeUntil: null });
  forbidden.taskGate.resolve(forbidden.taskResult);
  forbidden.accessGate.resolve(forbidden.accessResult);
  assert.deepEqual(await second, { ok: false, status: 403, error: "Forbidden" });
});

test("HTPR-10477: setMemberRole starts project and member reads together and keeps 401 before 400", async () => {
  const projectGate = deferred();
  const memberGate = deferred();
  const started = [];
  const setMemberRoleModule = loadModule("src/utils/controllers/projects/setMemberRole.ts", {
    "@/lib/prisma": {
      default: {
        project: {
          findUnique: () => {
            started.push("project");
            return projectGate.promise;
          },
        },
        member: {
          findFirst: () => {
            started.push("member");
            return memberGate.promise;
          },
        },
      },
    },
    "@/lib/flags": stubFlags({}),
    "@/lib/flags/definitions/htpr-7769-ai-team-settings": {
      HTPR_7769_AI_TEAM_SETTINGS_FLAG: "htpr-7769-ai-team-settings",
    },
  });
  const pending = setMemberRoleModule.default(1, 15, 42, "Admin");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["project", "member"]);
  projectGate.resolve({ id: 15, ownerId: 2 });
  memberGate.resolve(null);
  assert.equal((await pending).status, 401);
});

test("HTPR-10477: hasPaidPlan uses the join relation load strategy", async () => {
  let query;
  const { hasPaidPlan } = loadModule("src/utils/controllers/projects/boardQuota.ts", {
    "@/lib/prisma": {
      default: {
        team: {
          findMany: async (args) => {
            query = args;
            return [];
          },
        },
      },
    },
    "@/lib/flags": stubFlags({}),
  });
  assert.equal(await hasPaidPlan(7), false);
  assert.equal(query.relationLoadStrategy, "join");
});
