const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const CURRENT = { id: 1, parentTaskId: 50, subTasks: [{ id: 60 }] };
const TARGETS = [
  { id: 1, title: "Current", projectId: 15, uniqueIndex: 1 },
  { id: 50, title: "Parent", projectId: 15, uniqueIndex: 50 },
  { id: 60, title: "Subtask", projectId: 15, uniqueIndex: 60 },
  { id: 101, title: "First", projectId: 15, uniqueIndex: 2 },
  { id: 102, title: "Second", projectId: 16, uniqueIndex: 2 },
];
const FORBIDDEN = { status: 403, json: { message: "Forbidden" } };

function harness({ existing = [], readCurrent = async () => CURRENT, readTargets } = {}) {
  const calls = { current: [], targets: [], relations: [], writes: [] };
  const targetRead = readTargets ?? (async ({ where }) =>
    TARGETS.filter((task) => where.OR.some((pair) =>
      pair.projectId === task.projectId && pair.uniqueIndex === task.uniqueIndex)));
  const prisma = {
    project: { findMany: async () => assert.fail("The account boards must not be scanned") },
    task: {
      findFirst: (query) => { calls.current.push(query); return readCurrent(query); },
      findMany: (query) => { calls.targets.push(query); return targetRead(query); },
    },
    taskRelations: {
      findFirst: async () => assert.fail("Relations must be read in one batch"),
      findMany: async (query) => { calls.relations.push(query); return existing; },
      create: async ({ data }) => {
        calls.writes.push({ op: "create", ...data });
        return { id: 900 + calls.writes.length, ...data };
      },
      update: async ({ where, data }) => {
        calls.writes.push({ op: "update", id: where.id, ...data });
        return { id: where.id, ...data };
      },
    },
  };
  const { addRelatedTasks } = loadModule("src/utils/controllers/tasks/addRelatedTasks.ts", {
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (ownerId) => ({ ownerId }) },
  });
  const link = (relatedTasks) => addRelatedTasks({ currentTaskId: "1", relatedTasks }, 7);
  return { calls, link };
}

test("current and target tickets load concurrently inside the caller's boards", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const h = harness({
    readCurrent: async () => { await gate; return CURRENT; },
    readTargets: async () => { await gate; return TARGETS.slice(3); },
  });

  const pending = h.link([{ projectId: "15", uniqueIndex: "2" }, { projectId: 16, uniqueIndex: 2 }]);
  await new Promise((resolve) => setImmediate(resolve));
  const startedBeforeRelease = [h.calls.current.length, h.calls.targets.length];
  release();
  const result = await pending;

  assert.deepEqual(startedBeforeRelease, [1, 1]);
  assert.equal(result.status, 200);
  const project = { status: "Normal", ownerId: 7 };
  assert.deepEqual(h.calls.current[0].where, { id: 1, project });
  assert.deepEqual(h.calls.targets[0].where, {
    OR: [{ projectId: 15, uniqueIndex: 2 }, { projectId: 16, uniqueIndex: 2 }],
    project,
  });
});

test("existing relations load in one read for every distinct target", async () => {
  const h = harness();

  const result = await h.link([
    { projectId: 15, uniqueIndex: 2 },
    { projectId: 16, uniqueIndex: 2 },
    { projectId: 15, uniqueIndex: 2 },
  ]);

  assert.deepEqual(result.json.map(({ targetTaskId }) => targetTaskId), [101, 102]);
  assert.equal(h.calls.relations.length, 1);
  assert.deepEqual(h.calls.relations[0].where, {
    OR: [
      { sourceTaskId: 1, targetTaskId: { in: [101, 102] } },
      { sourceTaskId: { in: [101, 102] }, targetTaskId: 1 },
    ],
  });
});

test("a repeated target is created once and then updated only when its type changes", async () => {
  const h = harness();

  const result = await h.link([
    { projectId: 15, uniqueIndex: 2 },
    { projectId: 15, uniqueIndex: 2, relationType: "RelatedTo" },
    { projectId: 15, uniqueIndex: 2, relationType: "Duplicate" },
    { projectId: 15, uniqueIndex: 2, relationType: "Duplicate" },
  ]);

  const pair = { sourceTaskId: 1, targetTaskId: 101 };
  assert.deepEqual(h.calls.writes, [
    { op: "create", ...pair, relationType: "RelatedTo" },
    { op: "update", id: 901, ...pair, relationType: "Duplicate" },
  ]);
  assert.deepEqual(result, {
    status: 200,
    json: [{ id: 901, ...pair, relationType: "RelatedTo" }, { id: 901, ...pair, relationType: "Duplicate" }],
  });
});

test("the ticket itself, its parent and its subtasks are never linked", async () => {
  const h = harness();

  const result = await h.link([1, 50, 60].map((uniqueIndex) => ({ projectId: 15, uniqueIndex })));

  assert.deepEqual(result, { status: 200, json: [] });
  assert.deepEqual(h.calls.relations, []);
  assert.deepEqual(h.calls.writes, []);
});

const forward = { id: 5, sourceTaskId: 1, targetTaskId: 101, relationType: "RelatedTo" };
const reverse = { id: 6, sourceTaskId: 101, targetTaskId: 1, relationType: "RelatedTo" };
for (const [label, existing, relationType, writes] of [
  ["an unchanged relation is left alone", [forward], "RelatedTo", []],
  ["a changed type updates the relation", [forward], "Duplicate", [{ op: "update", ...forward, relationType: "Duplicate" }]],
  ["a reversed relation is turned around", [reverse], "RelatedTo", [{ op: "update", ...forward, id: 6 }]],
  ["a relation in the requested direction wins over its reverse", [forward, reverse], "RelatedTo", []],
]) {
  test(label, async () => {
    const h = harness({ existing });

    const result = await h.link([{ projectId: 15, uniqueIndex: 2, relationType }]);

    assert.equal(result.status, 200);
    assert.deepEqual(h.calls.writes, writes);
    assert.equal(result.json.length, writes.length);
  });
}

for (const [label, readTargets] of [
  ["when targets exist", undefined],
  ["when the target read fails", async () => { throw new Error("target read failed"); }],
]) {
  test(`an inaccessible current ticket is refused ${label}`, async () => {
    const h = harness({ readCurrent: async () => null, readTargets });

    assert.deepEqual(await h.link([{ projectId: 15, uniqueIndex: 2 }]), FORBIDDEN);
    assert.deepEqual(h.calls.relations, []);
    assert.deepEqual(h.calls.writes, []);
  });
}

test("a failed read of either side reports an error without writing", async () => {
  const fail = async () => { throw new Error("read failed"); };
  for (const options of [{ readCurrent: fail }, { readTargets: fail }]) {
    const h = harness(options);
    assert.deepEqual(await h.link([{ projectId: 15, uniqueIndex: 2 }]), { status: 500, json: [] });
    assert.deepEqual(h.calls.writes, []);
  }
});

test("unusable references are skipped without a target read", async () => {
  const h = harness();

  const result = await h.link([
    { projectId: "abc", uniqueIndex: 2 },
    { projectId: 15 },
    { projectId: 9_999_999_999, uniqueIndex: 2 },
  ]);

  assert.deepEqual(result, { status: 200, json: [] });
  assert.deepEqual(h.calls.targets, []);
});
