const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const PROJECT_ID = 15;
const USER_ID = 6;
const REFUSED = { status: 401, json: { message: "Only Board owner or admin can archive this board." } };

function project(row, select) {
  return row && Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]));
}

function loadSwitchView({ unsavedViewId = null, draft = null } = {}) {
  const calls = [];
  const view = { project_view: { id: "pv", projectId: PROJECT_ID, default_view_id: "default" } };
  const record = (name, row) => async (args) => {
    calls.push([name, args]);
    return project(row, args.select);
  };
  const tx = {
    view: {
      findFirst: async (args) => (args.where.id === "view" ? view : record("draft", draft)(args)),
      update: record("viewUpdate", { id: "view" }),
      delete: async (args) => {
        calls.push(["draftDelete", args]);
        return { id: args.where.id };
      },
    },
    user_Project_View: { upsert: record("stateUpsert", { id: "state", unsavedViewId }) },
    view_Last_Used: { upsert: record("lastUsedUpsert", { id: "last-used" }) },
  };
  const { POST } = loadModule("src/lib/api/project-writes/views/switch-view.ts", {
    "@/lib/prisma": { default: { view: { findFirst: async () => view }, $transaction: async (run) => run(tx) } },
    "@/lib/api/task-writes/route": { taskWriteRoute: (options) => (body) => options.operation(body, { userId: USER_ID }) },
    "./response": { viewWriteJson: (body, status) => ({ status, body }) },
    "@/utils/controllers/projects/getAllIncludes": { savedViewBoardAccessWhere: () => ({}) },
    "@/utils/controllers/projects/views/boardFilterWriteLock": { acquireBoardFilterWriteLock: async () => {} },
    "@/utils/controllers/projects/views/viewsHelperAPIfunctions": { default: async () => ({ id: "pv" }) },
  });
  const argsOf = (name) => calls.find(([label]) => label === name)?.[1];
  return { switchView: () => POST({ projectId: PROJECT_ID, newViewId: "view" }), argsOf };
}

test("switch-view reads back only the fields it uses and still removes the owned draft", async () => {
  const { switchView, argsOf } = loadSwitchView({ unsavedViewId: "draft", draft: { id: "draft", title: "Draft" } });
  assert.deepEqual(await switchView(), { status: 200, body: { id: "pv" } });
  assert.deepEqual(argsOf("stateUpsert").select, { unsavedViewId: true });
  assert.deepEqual(argsOf("viewUpdate").select, { id: true });
  assert.deepEqual(argsOf("lastUsedUpsert").select, { id: true });
  assert.deepEqual(argsOf("draft"), {
    where: { id: "draft", userId: USER_ID, project_view_id: "pv" },
    select: { id: true },
  });
  assert.equal(argsOf("draftDelete").where.id, "draft");
});

test("switch-view removes nothing when the draft is absent or not owned", async () => {
  const clean = loadSwitchView();
  assert.equal((await clean.switchView()).status, 200);
  assert.equal(clean.argsOf("draft"), undefined);
  assert.equal(clean.argsOf("draftDelete"), undefined);

  const foreign = loadSwitchView({ unsavedViewId: "draft" });
  assert.equal((await foreign.switchView()).status, 200);
  assert.equal(foreign.argsOf("draftDelete"), undefined);
});

for (const [row, expected] of [[{ id: PROJECT_ID }, true], [null, false]]) {
  test(`isProjectAdmin selects only the id and returns ${expected}`, async () => {
    const queries = [];
    const { default: isProjectAdmin } = loadModule("src/utils/controllers/projects/isProjectAdmin.ts", {
      "@/lib/prisma": { default: { project: { findFirst: async (args) => { queries.push(args); return row; } } } },
    });
    assert.equal(await isProjectAdmin(USER_ID, PROJECT_ID), expected);
    assert.deepEqual(queries, [{
      where: {
        id: PROJECT_ID,
        OR: [
          { ownerId: USER_ID },
          { members: { some: { userId: USER_ID, status: "Accepted", agentId: null, role: "Admin" } } },
        ],
      },
      select: { id: true },
    }]);
  });
}

function loadArchive() {
  const started = [];
  const queries = [];
  const writes = [];
  const board = Promise.withResolvers();
  const admin = Promise.withResolvers();
  const { default: archiveProject } = loadModule("src/utils/controllers/projects/archiveProject.ts", {
    "@/lib/prisma": { default: {
      project: { findUnique: (args) => { started.push("project"); queries.push(args); return board.promise; } },
      favorites: { deleteMany: async () => { writes.push("favorites"); return { count: 0 }; } },
    } },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, planLimitResponse: () => ({}) },
    "./boardQuota": {
      isDeletedBoardError: () => false,
      updateProjectStatus: async (id, status) => { writes.push([id, status]); },
    },
    "./getFirst": { default: async () => ({ json: { id: 99 } }) },
    "./isProjectAdmin": { default: (...args) => {
      assert.deepEqual(args, [USER_ID, PROJECT_ID]);
      started.push("admin");
      return admin.promise;
    } },
  });
  return { archive: () => archiveProject(PROJECT_ID, USER_ID), started, queries, writes, board, admin };
}

test("archiveProject starts the narrowed board read and the admin check together", async () => {
  const h = loadArchive();
  const result = h.archive();
  assert.deepEqual(h.started, ["project", "admin"]);
  assert.deepEqual(h.queries, [{ where: { id: PROJECT_ID }, select: { id: true, status: true } }]);
  h.admin.resolve(true);
  h.board.resolve({ id: PROJECT_ID, status: "Normal" });
  assert.deepEqual(await result, { status: 200, json: { message: "Success", firstProject: { id: 99 } } });
  assert.deepEqual(h.writes, [[PROJECT_ID, "Archive"], "favorites"]);
});

for (const [name, row, isAdmin] of [
  ["the board is missing", null, true],
  ["the user is not an admin", { id: PROJECT_ID, status: "Normal" }, false],
]) {
  test(`archiveProject refuses without writing when ${name}`, async () => {
    const h = loadArchive();
    h.board.resolve(row);
    h.admin.resolve(isAdmin);
    assert.deepEqual(await h.archive(), REFUSED);
    assert.deepEqual(h.writes, []);
  });
}
