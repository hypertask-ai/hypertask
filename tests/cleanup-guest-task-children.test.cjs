const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");

function blockingTaskChildren() {
  const schema = fs.readFileSync(path.join(root, "src/prisma/schema.prisma"), "utf8");
  const models = [];
  for (const match of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    const [, name, body] = match;
    if (name === "Task") continue;
    const blocks = body
      .split("\n")
      .some((line) => /^\s+\w+\s+Task\??\s+@relation\(/.test(line) && !/onDelete/.test(line));
    if (blocks) models.push(name[0].toLowerCase() + name.slice(1));
  }
  return models;
}

const FLAG_KEY = "htpr-10317-guest-cleanup-trashed-rows";

function flagStub(includeTrashed) {
  return {
    HTPR_10317_GUEST_CLEANUP_TRASHED_ROWS_FLAG: FLAG_KEY,
    isFeatureEnabled: async () => includeTrashed,
  };
}

function loadCleanup(calls, includeTrashed = true) {
  const guest = { uid: "guest_test" };
  const model = (name) =>
    new Proxy(
      {},
      {
        get: (_target, method) => async (args) => {
          calls.push(`${name}.${String(method)}`);
          if (name === "user" && method === "findUnique") return guest;
          if (name === "user" && method === "findMany") return [];
          if (name === "project" && method === "findUnique") return { owner: guest };
          if (name === "project" && method === "findMany") return [{ id: 7 }];
          if (name === "task" && method === "findMany") return [{ id: 70 }, { id: 71 }];
          if (method === "findMany") return [];
          return args;
        },
      },
    );
  const prisma = new Proxy({}, { get: (_target, name) => model(String(name)) });
  return loadModule("src/lib/demo/cleanupGuest.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/googleCalendar/connection": { googleCalendarDisconnectData: () => ({}) },
    "@/lib/flags": flagStub(includeTrashed),
  });
}

test("schema still has the tables this sweep must clear", () => {
  const children = blockingTaskChildren();
  for (const name of ["drafts", "task_Summary"]) {
    assert.ok(children.includes(name), `${name} should block task deletes`);
  }
});

test("every blocking task child is deleted before tasks, on both paths", async () => {
  const calls = [];
  const cleanup = loadCleanup(calls);
  await cleanup.deleteGuestCascade(1);

  const taskDeletes = calls.flatMap((call, index) => (call === "task.deleteMany" ? [index] : []));
  assert.equal(taskDeletes.length, 2, "board path and user path both delete tasks");

  let start = 0;
  for (const taskDelete of taskDeletes) {
    const before = calls.slice(start, taskDelete);
    for (const child of blockingTaskChildren()) {
      assert.ok(before.includes(`${child}.deleteMany`), `${child} rows must go before task.deleteMany`);
    }
    const readStatus = before.indexOf("readStatus.deleteMany");
    const notification = before.indexOf("notification.deleteMany");
    assert.ok(readStatus < notification, "readStatus before notification");
    start = taskDelete + 1;
  }
});

function rowMatches(row, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if ("in" in value) return value.in.includes(row[key]);
      if ("not" in value) return row[key] !== value.not;
    }
    return row[key] === value;
  });
}

function loadGuardedCleanup({ includeTrashed = true, projects, tasks } = {}) {
  const state = {
    projects: projects ?? [{ id: 7, ownerId: 1, owner: { uid: "guest_test" }, status: "Deleted" }],
    tasks: tasks ?? [
      { id: 70, projectId: 7, userId: 1, status: "Normal" },
      { id: 71, projectId: 7, userId: 1, status: "Deleted" },
      { id: 72, projectId: 8, userId: 1, status: "Deleted" },
    ],
    drafts: new Map([[71, true], [72, true]]),
  };
  const calls = [];
  const softDelete = loadModule("src/lib/db/softDeleteReads.ts");
  const model = (name, methods = {}) =>
    new Proxy(methods, {
      get(target, method) {
        if (method in target) return target[method];
        return async (args) => {
          calls.push({ model: name, method: String(method), where: args?.where });
          if (method === "findMany") return [];
          if (method === "deleteMany" || method === "updateMany") return { count: 0 };
          return null;
        };
      },
    });
  const prisma = new Proxy(
    {
      user: model("user", {
        findUnique: async ({ where }) => (where.id === 1 ? { uid: "guest_test" } : null),
      }),
      project: model("project", {
        findUnique: (args) => {
          calls.push({ model: "project", method: "findUnique", where: args?.where });
          return softDelete.guardSoftDeleteRead({
            model: "Project",
            operation: "findUnique",
            args,
            query: async (queryArgs) =>
              state.projects.find((row) => rowMatches(row, queryArgs.where)) ?? null,
          });
        },
        findMany: (args) => {
          calls.push({ model: "project", method: "findMany", where: args?.where });
          return softDelete.guardSoftDeleteRead({
            model: "Project",
            operation: "findMany",
            args,
            query: async (queryArgs) =>
              state.projects
                .filter((row) => rowMatches(row, queryArgs.where))
                .map(({ id }) => ({ id })),
          });
        },
        deleteMany: async ({ where }) => {
          const ids = state.projects.filter((row) => rowMatches(row, where)).map((row) => row.id);
          calls.push({ model: "project", method: "deleteMany", where, ids });
          state.projects = state.projects.filter((row) => !ids.includes(row.id));
          return { count: ids.length };
        },
      }),
      task: model("task", {
        findMany: (args) => {
          calls.push({ model: "task", method: "findMany", where: args?.where });
          return softDelete.guardSoftDeleteRead({
            model: "Task",
            operation: "findMany",
            args,
            query: async (queryArgs) =>
              state.tasks
                .filter((row) => rowMatches(row, queryArgs.where))
                .map(({ id }) => ({ id })),
          });
        },
        deleteMany: async ({ where }) => {
          const ids = state.tasks.filter((row) => rowMatches(row, where)).map((row) => row.id);
          calls.push({ model: "task", method: "deleteMany", where, ids });
          const blocked = ids.filter((id) => state.drafts.has(id));
          if (blocked.length) throw new Error(`P2003 Drafts_taskId_fkey ${blocked.join(",")}`);
          state.tasks = state.tasks.filter((row) => !ids.includes(row.id));
          return { count: ids.length };
        },
      }),
      drafts: model("drafts", {
        deleteMany: async ({ where }) => {
          const ids = where.taskId?.in ?? [];
          calls.push({ model: "drafts", method: "deleteMany", where, ids });
          for (const id of ids) state.drafts.delete(id);
          return { count: ids.length };
        },
      }),
    },
    { get: (target, name) => target[name] ?? model(String(name)) },
  );
  const cleanup = loadModule("src/lib/demo/cleanupGuest.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/googleCalendar/connection": { googleCalendarDisconnectData: () => ({}) },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { deletePageFromTurbopuffer: async () => {} },
    "@/lib/flags": flagStub(includeTrashed),
  });
  return { cleanup, calls, state };
}

test("the soft delete guard hides trashed guest projects and tasks without anyStatus", async () => {
  const softDelete = loadModule("src/lib/db/softDeleteReads.ts");
  const projects = [{ id: 7, ownerId: 1, status: "Deleted" }];
  const tasks = [
    { id: 70, projectId: 7, status: "Normal" },
    { id: 71, projectId: 7, status: "Deleted" },
  ];
  const query = (rows) => async (args) => rows.filter((row) => rowMatches(row, args.where));
  const findOne = (rows) => async (args) => rows.find((row) => rowMatches(row, args.where)) ?? null;

  assert.equal(
    await softDelete.guardSoftDeleteRead({
      model: "Project",
      operation: "findUnique",
      args: { where: { id: 7 } },
      query: findOne(projects),
    }),
    null,
  );
  assert.deepEqual(
    (
      await softDelete.guardSoftDeleteRead({
        model: "Task",
        operation: "findMany",
        args: { where: { projectId: 7 } },
        query: query(tasks),
      })
    ).map((task) => task.id),
    [70],
  );
  assert.deepEqual(
    await softDelete.guardSoftDeleteRead({
      model: "Project",
      operation: "findUnique",
      args: { where: { id: 7, ...softDelete.anyStatus } },
      query: findOne(projects),
    }),
    projects[0],
  );
  assert.deepEqual(
    (
      await softDelete.guardSoftDeleteRead({
        model: "Task",
        operation: "findMany",
        args: { where: { projectId: 7, ...softDelete.anyStatus } },
        query: query(tasks),
      })
    ).map((task) => task.id),
    [70, 71],
  );
});

test("deleteGuestProjectCascade clears drafts for trashed tasks before deleting tasks", async () => {
  const { cleanup, calls } = loadGuardedCleanup();

  await cleanup.deleteGuestProjectCascade(7);

  const drafts = calls.find((call) => call.model === "drafts" && call.method === "deleteMany");
  const taskDelete = calls.find((call) => call.model === "task" && call.method === "deleteMany");
  assert.deepEqual([...drafts.ids].sort((a, b) => a - b), [70, 71]);
  assert.ok(calls.indexOf(drafts) < calls.indexOf(taskDelete));
  assert.deepEqual([...taskDelete.ids].sort((a, b) => a - b), [70, 71]);
});

test("deleteGuestCascade clears drafts for trashed projects and standalone trashed tasks before deleting tasks", async () => {
  const { cleanup, calls } = loadGuardedCleanup();

  await cleanup.deleteGuestCascade(1);

  const taskDeletes = calls.filter((call) => call.model === "task" && call.method === "deleteMany");
  const draftCalls = calls.filter((call) => call.model === "drafts" && call.method === "deleteMany");
  assert.equal(taskDeletes.length, 2);
  assert.deepEqual(
    draftCalls.flatMap((call) => call.ids).sort((a, b) => a - b),
    [70, 71, 72],
  );
  for (const taskDelete of taskDeletes) {
    const cleared = draftCalls
      .filter((call) => calls.indexOf(call) < calls.indexOf(taskDelete))
      .flatMap((call) => call.ids);
    for (const id of taskDelete.ids) {
      assert.ok(cleared.includes(id), `drafts for task ${id} must be deleted before task.deleteMany`);
    }
  }
  assert.ok(
    calls.some(
      (call) => call.model === "project" && call.method === "deleteMany" && call.where.id === 7,
    ),
  );
});

test("flag off keeps legacy reads without anyStatus on the user cleanup path", async () => {
  const { cleanup, calls } = loadGuardedCleanup({ includeTrashed: false });

  await assert.rejects(cleanup.deleteGuestCascade(1), /P2003 Drafts_taskId_fkey 71,72/);

  const projectReads = calls.filter((call) => call.model === "project" && call.method === "findMany");
  const taskReads = calls.filter((call) => call.model === "task" && call.method === "findMany");
  assert.equal(projectReads.length, 1);
  assert.deepEqual(projectReads[0].where, { ownerId: 1 });
  assert.equal(taskReads.length, 1);
  assert.deepEqual(taskReads[0].where, { userId: 1 });
});

test("flag off keeps legacy reads without anyStatus on the project cleanup path", async () => {
  const { cleanup, calls } = loadGuardedCleanup({
    includeTrashed: false,
    projects: [{ id: 7, ownerId: 1, owner: { uid: "guest_test" }, status: "Normal" }],
    tasks: [
      { id: 70, projectId: 7, userId: 1, status: "Normal" },
      { id: 71, projectId: 7, userId: 1, status: "Deleted" },
    ],
  });

  await assert.rejects(cleanup.deleteGuestProjectCascade(7), /P2003 Drafts_taskId_fkey 71/);

  const projectRead = calls.find((call) => call.model === "project" && call.method === "findUnique");
  const taskRead = calls.find((call) => call.model === "task" && call.method === "findMany");
  assert.deepEqual(projectRead.where, { id: 7 });
  assert.deepEqual(taskRead.where, { projectId: 7 });
});

test("htpr-10317 guest cleanup flag ships as Owner + QA data-deletion bugfix", () => {
  const definition = loadModule(
    "src/lib/flags/definitions/htpr-10317-guest-cleanup-trashed-rows.ts",
  ).default;
  assert.equal(definition.key, FLAG_KEY);
  assert.equal(definition.kind, "bugfix");
  assert.equal(definition.defaultMode, "OWNER_AND_QA");
  assert.equal(definition.releaseRisk.highRisk, "data-deletion");
});
