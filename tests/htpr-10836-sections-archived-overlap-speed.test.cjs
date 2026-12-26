const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const user = deferred();
  const tasks = deferred();
  const started = [];
  const includeOptions = [];
  const taskQueries = [];
  const attached = [];
  const { default: getArchivedTasks } = loadModule("src/utils/controllers/tasks/getArchivedTasksByProject.ts", {
    "@/lib/prisma": {
      default: {
        user: { findUnique: () => { started.push("user"); return user.promise; } },
        task: {
          findMany: (query) => {
            started.push("tasks");
            taskQueries.push(query);
            return tasks.promise;
          },
        },
      },
    },
    "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (task) => ({ ...task, stripped: true }) },
    "@/utils/controllers/projects/getAllIncludes": {
      getFullTaskInclude: (options) => { includeOptions.push(options); return {}; },
      getProjectWhere: (userId) => ({ ownerId: userId }),
      taskBoardOmit: {},
    },
    "./attachWaitingOnUsers": {
      attachWaitingOnUsers: async (rows, userId) => {
        attached.push({ rows, userId });
        return rows.map((row) => ({ ...row, waitingOnUsers: [{ id: 77 }] }));
      },
    },
  });
  return { user, tasks, started, includeOptions, taskQueries, attached, getArchivedTasks };
}

test("archived project tasks start loading before the user lookup settles", async () => {
  const fx = fixture();
  const pending = fx.getArchivedTasks("15", "985");
  await new Promise((resolve) => setImmediate(resolve));
  const startedWhileUserPending = [...fx.started];
  fx.user.resolve({ id: 985 });
  fx.tasks.resolve([{ id: 5 }]);
  const result = await pending;

  assert.deepEqual(startedWhileUserPending.sort(), ["tasks", "user"]);
  assert.deepEqual(fx.includeOptions, [{ userId: 985, userDbId: 985, currentUserId: 985 }]);
  assert.deepEqual(fx.taskQueries[0].where, {
    projectId: 15,
    status: "Archive",
    project: { status: "Normal", ownerId: 985 },
  });
  assert.deepEqual(fx.attached, [{ rows: [{ id: 5, stripped: true }], userId: 985 }]);
  assert.deepEqual(result, { status: 200, json: [{ id: 5, stripped: true, waitingOnUsers: [{ id: 77 }] }] });
});

test("a missing user gets a 400 and no archived tasks", async () => {
  const fx = fixture();
  const pending = fx.getArchivedTasks("15", "985");
  fx.tasks.resolve([{ id: 5 }]);
  fx.user.resolve(null);

  assert.deepEqual(await pending, { status: 400, json: { message: "User not found" } });
  assert.deepEqual(fx.attached, []);
});

test("invalid ids return an empty list without any lookup", async () => {
  const fx = fixture();

  assert.deepEqual(await fx.getArchivedTasks("invalid", "985"), { status: 200, json: [] });
  assert.deepEqual(fx.started, []);
});
