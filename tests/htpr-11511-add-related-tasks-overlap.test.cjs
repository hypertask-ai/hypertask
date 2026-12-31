const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const CURRENT = { id: 1, parentTaskId: null, subTasks: [] };
const TARGET = { id: 101, title: "First", projectId: 15, uniqueIndex: 2 };
const LINK = [{ projectId: 15, uniqueIndex: 2 }];
const settle = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function harness(relatedTasks) {
  const started = [];
  const writes = [];
  const current = deferred();
  const targets = deferred();
  const prisma = {
    project: { findMany: async () => [{ id: 15 }] },
    task: {
      findFirst: () => { started.push("current"); return current.promise; },
      findMany: () => { started.push("targets"); return targets.promise; },
    },
    taskRelations: {
      findMany: async () => { started.push("relations"); return []; },
      create: async ({ data }) => { writes.push(data); return { id: 900, ...data }; },
      update: async () => assert.fail("No relation exists to update"),
    },
  };
  const { addRelatedTasks } = loadModule("src/utils/controllers/tasks/addRelatedTasks.ts", {
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (ownerId) => ({ ownerId }) },
  });
  const result = addRelatedTasks({ currentTaskId: "1", relatedTasks }, 7);
  return { started, writes, current, targets, result };
}

test("current and target tickets are read together and the relation is created", async () => {
  const h = harness(LINK);
  await settle();
  assert.deepEqual([...h.started].sort(), ["current", "targets"]);

  h.targets.resolve([TARGET]);
  await settle();
  assert.deepEqual(h.writes, []);

  h.current.resolve(CURRENT);
  const pair = { sourceTaskId: 1, targetTaskId: 101, relationType: "RelatedTo" };
  assert.deepEqual(await h.result, { status: 200, json: [{ id: 900, ...pair }] });
  assert.deepEqual(h.writes, [pair]);
});

for (const [label, finishTargets] of [
  ["found targets", ({ targets }) => targets.resolve([TARGET])],
  ["a failed target read", ({ targets }) => targets.reject(new Error("targets failed"))],
]) {
  test(`a forbidden current ticket returns 403 without writes despite ${label}`, async () => {
    const h = harness(LINK);
    await settle();
    finishTargets(h);
    h.current.resolve(null);

    assert.deepEqual(await h.result, { status: 403, json: { message: "Forbidden" } });
    assert.equal(h.started.includes("relations"), false);
    assert.deepEqual(h.writes, []);
  });
}

test("a failed read of either ticket returns 500 without writes", async () => {
  for (const [failing, passing, value] of [["current", "targets", [TARGET]], ["targets", "current", CURRENT]]) {
    const h = harness(LINK);
    await settle();
    h[failing].reject(new Error(`${failing} failed`));
    h[passing].resolve(value);

    assert.deepEqual(await h.result, { status: 500, json: [] });
    assert.deepEqual(h.writes, []);
  }
});

test("empty related tickets skip the target read", async () => {
  const h = harness([]);
  h.current.resolve(CURRENT);

  assert.deepEqual(await h.result, { status: 200, json: [] });
  assert.deepEqual(h.started, ["current"]);
  assert.deepEqual(h.writes, []);
});
