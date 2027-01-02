const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const row = (id, section_title, ranking) => ({
  id, projectId: 15, section_title, ranking, visibility: true, deleted: false, isDone: null,
  wipLimit: 4, autoAssignUserId: 7, autoAssignAgentId: "agent-1", createdAt: "unread", description: "unread",
});
const project = (record, select) => {
  assert.ok(select, "every section query names its columns");
  return Object.fromEntries(Object.keys(select).map((key) => [key, record[key]]));
};

function fixture() {
  const source = row(91, "Todo", "A"), destination = row(92, "Done", "B");
  const selects = {}, moves = [], history = [], viewUpdates = [], viewRemovals = [];
  const read = (name, record) => async ({ select }) => {
    selects[name] = select;
    return project(record, select);
  };
  const tx = {
    section: { update: async ({ data, select }) => {
      selects.update = select;
      return project(Object.assign(source, data), select);
    } },
    task: { updateManyAndReturn: async (args) => {
      moves.push(args);
      return [{ id: 42 }];
    } },
    taskSectionEvent: { createMany: async ({ data }) => history.push(...data.map(({ timestamp, ...event }) => event)) },
  };
  const service = loadModule("src/utils/controllers/section/sectionService.ts", {
    "@/lib/prisma": { default: {
      project: { findFirst: async () => ({ id: 15 }) },
      section: {
        findUnique: read("existing", source),
        findFirst: (args) => args.where.id.not ? read("destination", destination)(args) : read("target", source)(args),
      },
      $transaction: async (work) => work(tx),
    } },
    "@/utils/controllers/notifications/agentFirstTaskEmail": {},
    "@/lib/telemetry/activationOccurrences": {},
    "@/lib/telemetry/savedWork": { enqueueColumnRenamed: async () => "rename-key", processAnalyticsIntentSoon: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/utils/generateRank": { default: () => "A" },
    "./viewHelpers": {
      updateSectionInAllViews: async (...args) => viewUpdates.push(args),
      removeSectionFromAllViews: async (...args) => viewRemovals.push(args),
    },
  });
  return { service, selects, moves, history, viewUpdates, viewRemovals };
}

const existingSelect = { projectId: true, section_title: true, wipLimit: true, deleted: true };
const updateSelect = {
  id: true, section_title: true, projectId: true, visibility: true, deleted: true,
  ranking: true, isDone: true, wipLimit: true, autoAssignUserId: true, autoAssignAgentId: true,
};

test("updateSection renames a column from narrowed rows", async () => {
  const f = fixture();
  const result = await f.service.updateSection({ sectionId: 91, projectId: 15, section_title: "Backlog", wipLimit: 4, userId: 985 });
  assert.deepEqual(result, { status: 200, json: {
    id: 91, section_title: "Backlog", projectId: 15, visibility: true, deleted: false,
    ranking: "A", isDone: null, wipLimit: 4, autoAssignUserId: 7, autoAssignAgentId: "agent-1",
  } });
  assert.deepEqual(f.selects, { existing: existingSelect, update: updateSelect });
  assert.deepEqual(f.history, [{ taskId: 42, from: "Todo", to: "Backlog", userId: 985 }]);
  assert.deepEqual(f.viewUpdates, [[15, 91, { section_title: "Backlog" }]]);
});

test("deleteSection moves cards and removes the column from narrowed rows", async () => {
  const f = fixture();
  const result = await f.service.deleteSection({ sectionId: 91, projectId: 15, userId: 985 });
  assert.deepEqual(result, { status: 204, movedTaskCount: 1, destinationSection: { id: 92, title: "Done" } });
  assert.deepEqual(f.selects, {
    target: { section_title: true },
    destination: { id: true, section_title: true },
    existing: existingSelect,
    update: updateSelect,
  });
  assert.deepEqual(f.moves[0].where.OR, [{ sectionId: 91 }, { section: "Todo" }]);
  assert.equal(f.moves[0].data.sectionId, 92);
  assert.equal(f.moves[0].data.section, "Done");
  assert.deepEqual(f.history, [{ taskId: 42, from: "Todo", to: "Done", userId: 985 }]);
  assert.deepEqual(f.viewRemovals, [[91, 15]]);
});
