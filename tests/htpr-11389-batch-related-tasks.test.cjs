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

function harness(existing = []) {
  const calls = { relations: [], writes: [] };
  const prisma = {
    project: { findMany: async () => [{ id: 15 }, { id: 16 }] },
    task: {
      findFirst: async () => CURRENT,
      findMany: async ({ where }) =>
        TARGETS.filter((task) =>
          where.OR.some((pair) => pair.projectId === task.projectId && pair.uniqueIndex === task.uniqueIndex)),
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
  return { calls, link: (relatedTasks) => addRelatedTasks({ currentTaskId: "1", relatedTasks }, 7) };
}

test("existing relations load in one read for every distinct linkable target", async () => {
  const h = harness();
  const result = await h.link([
    { projectId: 15, uniqueIndex: 2 },
    { projectId: 16, uniqueIndex: 2 },
    { projectId: 15, uniqueIndex: 2 },
    { projectId: 15, uniqueIndex: 50 },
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

test("repeated targets create once and update only on type change", async () => {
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
  assert.equal(result.status, 200);
});

test("self, parent and subtask references skip the relation read", async () => {
  const h = harness();
  const result = await h.link([1, 50, 60].map((uniqueIndex) => ({ projectId: 15, uniqueIndex })));

  assert.deepEqual(result, { status: 200, json: [] });
  assert.deepEqual(h.calls.relations, []);
  assert.deepEqual(h.calls.writes, []);
});

test("forward and reverse existing relations preserve update semantics", async () => {
  const reverse = { id: 6, sourceTaskId: 101, targetTaskId: 1, relationType: "RelatedTo" };
  const h = harness([reverse]);
  const result = await h.link([{ projectId: 15, uniqueIndex: 2, relationType: "RelatedTo" }]);

  assert.equal(result.status, 200);
  assert.deepEqual(h.calls.writes, [{ op: "update", id: 6, sourceTaskId: 1, targetTaskId: 101, relationType: "RelatedTo" }]);
});
