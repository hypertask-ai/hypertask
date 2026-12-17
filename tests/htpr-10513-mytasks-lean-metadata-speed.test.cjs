const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

test("getAllMinimal MyTasks mode selects lean board metadata and ordered sections", async () => {
  const queries = [];
  const loaded = loadModule("src/utils/controllers/projects/getAllMinimal.ts", {
    "@/lib/prisma": {
      default: {
        project: {
          findMany: async (query) => {
            queries.push(query);
            return [];
          },
        },
      },
    },
    "@/utils/controllers/projects/getAllIncludes": {
      getProjectWhere: () => ({ ownerId: 7 }),
    },
    "@/lib/ai/teamBillingSnapshotSelect": { teamBillingSnapshotSelect: {} },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {
      sanitizeProjectBoardFilters: (project) => project,
    },
  });
  const result = await loaded.default(7, "MyTasks");
  assert.equal(result.status, 200);
  assert.equal(queries.length, 1);
  const query = queries[0];
  assert.equal(query.relationLoadStrategy, "join");
  assert.equal("_count" in query.select, false);
  assert.deepEqual(query.select.owner, {
    select: { id: true, displayName: true, photoURL: true },
  });
  assert.equal(query.select.members.where.agentId, null);
  assert.deepEqual(query.select.members.select, {
    user: { select: { id: true, displayName: true, photoURL: true } },
  });
  assert.deepEqual(query.select.labels, {
    select: { id: true, value: true },
  });
  assert.equal(query.select.section.where.deleted, false);
  assert.deepEqual(query.select.section.orderBy, { ranking: "asc" });
  assert.deepEqual(query.select.section.select, {
    id: true,
    projectId: true,
    section_title: true,
    isDone: true,
  });
});

test("getMyTasks reuses preloaded sections and skips the section query", async () => {
  const calls = [];
  let sectionQueries = 0;
  const loaded = loadModule("src/utils/controllers/tasks/myTasks.ts", {
    "@/lib/prisma": {
      default: {
        task: {
          findMany: async () => [
            {
              id: 101,
              projectId: 1,
              sectionId: 10,
              section: "Todo",
              dueDate: null,
              project: { id: 1, title: "Board" },
              assignees: [],
            },
          ],
        },
        section: {
          findMany: async () => {
            sectionQueries += 1;
            return [{ id: 10, projectId: 1, section_title: "Todo", isDone: null }];
          },
        },
      },
    },
    "../projects/getAllMinimal": {
      default: async (...args) => {
        calls.push(args);
        return {
          json: [
            {
              id: 1,
              name: "board-1",
              title: "Board",
              owner: { id: 7, displayName: "Owner", photoURL: null },
              members: [
                { user: { id: 8, displayName: "Member", photoURL: null } },
              ],
              labels: [{ id: "label-1", value: "Label" }],
              section: [
                { id: 10, projectId: 1, section_title: "Todo", isDone: false },
              ],
            },
          ],
        };
      },
    },
  });
  const result = await loaded.default(7, true, undefined, { throwOnError: true });
  assert.deepEqual(calls, [[7, "MyTasks"]]);
  assert.equal(sectionQueries, 0);
  assert.deepEqual(result.sections[0].items[0].myTasksSection, {
    id: 10,
    isDone: false,
  });
  assert.deepEqual(result.boards, [
    {
      id: 1,
      title: "Board",
      sections: [{ id: 10, title: "Todo", isDone: false }],
      labels: [{ id: "label-1", name: "Label" }],
      members: [
        { id: 7, displayName: "Owner", photoURL: null },
        { id: 8, displayName: "Member", photoURL: null },
      ],
    },
  ]);
});

test("getMyTasks falls back to section findMany when projects omit section", async () => {
  let sectionQueries = 0;
  const loaded = loadModule("src/utils/controllers/tasks/myTasks.ts", {
    "@/lib/prisma": {
      default: {
        task: { findMany: async () => [] },
        section: {
          findMany: async () => {
            sectionQueries += 1;
            return [{ id: 10, projectId: 1, section_title: "Todo", isDone: null }];
          },
        },
      },
    },
    "../projects/getAllMinimal": {
      default: async () => ({
        json: [
          { id: 1, title: "Board", owner: null, members: [], labels: [] },
        ],
      }),
    },
  });
  const result = await loaded.default(7, true, undefined, { throwOnError: true });
  assert.equal(sectionQueries, 1);
  assert.deepEqual(result.boards[0].sections, [
    { id: 10, title: "Todo", isDone: null },
  ]);
});
