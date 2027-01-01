const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const PROJECT_ID = 15;
const accessWhere = { ownerId: 6 };

function setup({ currentPrefix = "OLD" } = {}) {
  const calls = { upsert: [], update: [], findUnique: [] };
  const board = { id: PROJECT_ID, title: "Board", uniqueIdentifier: "NEW", tasks: [] };
  const tx = {
    $executeRaw: async () => 1,
    project: {
      findFirst: async ({ where }) =>
        where.id === PROJECT_ID ? { id: PROJECT_ID, teamId: "team-a", uniqueIdentifier: currentPrefix } : null,
      update: async (args) => {
        calls.update.push(args);
        return { id: PROJECT_ID };
      },
      findUnique: async (args) => {
        calls.findUnique.push(args);
        return board;
      },
    },
    projectPrefixAlias: {
      upsert: async (args) => {
        calls.upsert.push(args);
        return { id: 1 };
      },
    },
  };
  const { changeProjectPrefix } = loadModule("src/utils/controllers/projects/update.ts", {
    "@prisma/client": { SortingMode: {} },
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } },
    "@/lib/projectPrefix": { normalizeProjectPrefix: (value) => value },
    "./getAllIncludes": { taskWriteAccessWhere: () => accessWhere },
    "../turbopuffer/turbopufferHelper": {
      upsertTaskToTurbopuffer: async () => {},
      upsertAllCommentsToTurbopuffer: async () => {},
    },
    "@vercel/functions": { waitUntil: () => {} },
  });
  const change = (settings) => changeProjectPrefix(PROJECT_ID, "NEW", { id: 6 }, null, settings);
  return { board, calls, change };
}

test("the previous prefix alias is upserted and returns only its id", async () => {
  const { calls, change } = setup();
  assert.equal((await change()).status, 200);
  assert.deepEqual(calls.upsert, [{
    where: { projectId_prefix: { projectId: PROJECT_ID, prefix: "OLD" } },
    create: { projectId: PROJECT_ID, prefix: "OLD" },
    update: {},
    select: { id: true },
  }]);
});

test("the board prefix and settings are updated and return only the board id", async () => {
  const { calls, change } = setup();
  assert.equal((await change({ title: "Renamed" })).status, 200);
  assert.deepEqual(calls.update, [{
    where: { id: PROJECT_ID, status: { not: "Deleted" }, AND: accessWhere },
    data: { title: "Renamed", uniqueIdentifier: "NEW" },
    select: { id: true },
  }]);
});

test("the response is the full board from the final read, not the narrowed write", async () => {
  const { board, calls, change } = setup();
  assert.deepEqual(await change(), { status: 200, json: board });
  assert.deepEqual(calls.findUnique, [{
    where: { id: PROJECT_ID },
    include: { tasks: { select: { id: true } } },
    relationLoadStrategy: "join",
  }]);
});

test("an unchanged prefix writes no alias and still narrows the board update", async () => {
  const { calls, change } = setup({ currentPrefix: "NEW" });
  assert.equal((await change()).status, 200);
  assert.deepEqual(calls.upsert, []);
  assert.deepEqual(calls.update.map(({ select }) => select), [{ id: true }]);
});
