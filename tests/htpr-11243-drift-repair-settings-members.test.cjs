const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));

function deferredCalls() {
  const calls = [];
  const start = (key) => new Promise((resolve, reject) => { calls.push({ key, resolve, reject }); });
  return { calls, start, keys: () => calls.map((call) => call.key) };
}

function driftLoader(rows, start) {
  return loadModule("src/lib/search/runIndexDriftRepair.ts", {
    "@/lib/prisma": { default: {
      task: { findMany: async () => rows },
      comment: { groupBy: () => start("counts") },
    } },
    "@/lib/turbopuffer": {
      default: { namespace: (name) => ({ query: (body) => start(name === "tasks" ? "tasks" : Number(body.filters[2])) }) },
      turbopufferNamespaces: { task: { name: "tasks" }, comment: { name: "comments" } },
    },
    "@/utils/controllers/turbopuffer/turbopufferHelper": {},
  }).loadIndexDriftPage;
}

test("a drift page overlaps its reads, bounds comment queries and keeps every copy on its task", async () => {
  const rows = Array.from({ length: 11 }, (_, index) => ({ id: index + 1, title: `Task ${index + 1}`, projectId: 15, updatedAt: null }));
  const { calls, start, keys } = deferredCalls();
  const pending = driftLoader(rows, start)(0, 11);
  await tick();
  assert.deepEqual(keys(), ["counts", "tasks"]);

  calls[1].resolve({ rows: [{ id: "2", updatedAt: "today", keywordOnly: true }, { id: "bad" }] });
  calls[0].resolve(rows.slice(0, 10).map(({ id }) => ({ taskId: id, _count: { _all: 1 } })));
  await tick();
  assert.deepEqual(keys().slice(2), [1, 2, 3, 4, 5, 6, 7, 8]);

  const answer = ({ key, resolve }) => resolve({ rows: key === 3 ? [] : [{ taskTitle: `Task ${key}`, taskProjectId: 15 }] });
  calls.slice(3, 10).reverse().forEach(answer);
  await tick();
  assert.equal(calls.length, 10);
  answer(calls[2]);
  await tick();
  assert.deepEqual(keys().slice(10), [9, 10]);
  calls.slice(10).reverse().forEach(answer);

  const page = await pending;
  const copy = (id) => ({
    taskTitle: `Task ${id}`, taskStatus: "", taskTicketNumber: "", taskUniqueIndex: "",
    taskProjectId: "15", taskUpdatedAt: "", keywordOnly: false,
  });
  assert.deepEqual([...page.indexedTasks], rows.map(({ id }) => [id, id === 2 ? { updatedAt: "today", keywordOnly: true } : null]));
  assert.deepEqual([...page.indexedComments], rows.slice(0, 10).map(({ id }) => [id, id === 3 ? null : copy(id)]));
  assert.equal(page.batchFull, true);
});

test("an empty drift page skips the count and index reads", async () => {
  const { calls, start } = deferredCalls();
  const page = await driftLoader([], start)(0, 50);
  assert.equal(calls.length, 0);
  assert.deepEqual([page.tasks.length, page.indexedTasks.size, page.indexedComments.size, page.batchFull], [0, 0, 0, false]);
});

function openMembers(section) {
  const { calls, start, keys } = deferredCalls();
  const { readSettingsPage } = loadModule("src/lib/ai/settings/actions.ts", {
    "@/lib/prisma": { default: { project: { findFirst: () => start("project") } } },
    "@/lib/themeVisibilityServer": {},
    "@/lib/themePreferences": {},
    "@/utils/controllers/projects/setMemberRole": { default: async () => undefined },
    "@/utils/controllers/notifications/updateNotificationMatrix": {},
    "@/lib/realtime/server": {},
    "./team": { readTeamSettingsPage: () => start("team") },
    "./teamAreas": {},
  });
  const page = readSettingsPage(7, { section, projectId: 15 });
  return { calls, keys, page };
}

for (const section of ["members", "board-members"]) {
  test(`${section} overlaps the board and team reads`, async () => {
    const { calls, keys, page } = openMembers(section);
    await tick();
    assert.deepEqual(keys(), ["project", "team"]);
    calls[1].resolve({ team: { id: "team-1" } });
    calls[0].resolve({ title: "Work", ownerId: 7, members: [] });
    assert.deepEqual(await page, { board: "Work", ownerId: 7, canChangeRoles: true, members: [], team: { id: "team-1" } });
  });

  test(`${section} reports board failures before team failures`, async () => {
    const outcomes = [
      [(project) => project.resolve(null), /^Error: Board not found or access denied\.$/],
      [(project) => project.reject(new Error("board read failed")), /board read failed/],
      [(project) => project.resolve({ title: "Work", ownerId: 7, members: [] }), /team read failed/],
    ];
    for (const [settleProject, expected] of outcomes) {
      const { calls, keys, page } = openMembers(section);
      const rejected = assert.rejects(page, expected);
      await tick();
      assert.deepEqual(keys(), ["project", "team"]);
      calls[1].reject(new Error("team read failed"));
      await tick();
      settleProject(calls[0]);
      await rejected;
    }
  });
}
