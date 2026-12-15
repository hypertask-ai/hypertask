const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadSearchAll({ mentionResults = [], taskResults = [] } = {}) {
  const taskQueries = [];
  const mentionCalls = [];
  const loaded = loadModule("src/utils/controllers/tasks/searchAll.ts", {
    "@/lib/prisma": {
      __esModule: true,
      default: {
        task: {
          findMany: async (query) => {
            taskQueries.push(query);
            return taskResults;
          },
        },
      },
    },
    "./taskMentionSearch": {
      default: async (props) => {
        mentionCalls.push(props);
        return mentionResults;
      },
    },
  });
  return { searchAll: loaded.default, taskQueries, mentionCalls };
}

test("tasksSearchAll joins relations and queries ticketNumber once for plain text", async () => {
  const { searchAll, taskQueries } = loadSearchAll();
  const result = await searchAll([15], "test");

  assert.equal(result.status, 200);
  assert.equal(taskQueries.length, 1);
  assert.equal(taskQueries[0].relationLoadStrategy, "join");

  const ticketNumberClauses = taskQueries[0].where.OR.filter(
    (clause) => clause.ticketNumber,
  );
  assert.equal(ticketNumberClauses.length, 1);
  assert.equal(ticketNumberClauses[0].ticketNumber.contains, "test");
});

test("tasksSearchAll joins both queries and keeps both ticketNumber clauses for ticket references", async () => {
  const { searchAll, taskQueries } = loadSearchAll();
  const result = await searchAll([15], "HTPR123");

  assert.equal(result.status, 200);
  assert.equal(taskQueries.length, 2);
  for (const query of taskQueries) {
    assert.equal(query.relationLoadStrategy, "join");
  }

  const exactQuery = taskQueries.find((query) => query.where.ticketNumber);
  const mainQuery = taskQueries.find((query) => query.where.OR);
  assert.equal(exactQuery.where.ticketNumber.equals, "HTPR-123");

  const ticketNumberContains = mainQuery.where.OR
    .filter((clause) => clause.ticketNumber)
    .map((clause) => clause.ticketNumber.contains);
  assert.deepEqual(ticketNumberContains, ["htpr123", "htpr-123"]);
});

test("tasksSearchAll returns an empty list without querying when projectIds is empty", async () => {
  const { searchAll, taskQueries, mentionCalls } = loadSearchAll();
  const result = await searchAll([], "test");

  assert.deepEqual(result, { status: 200, json: [] });
  assert.equal(taskQueries.length, 0);
  assert.equal(mentionCalls.length, 0);
});

test("taskMentionSearch joins relations and preserves returned tasks", async () => {
  const rows = [{ id: 3, title: "Mentioned task", projectId: 15 }];
  let query;
  const loaded = loadModule(
    "src/utils/controllers/tasks/taskMentionSearch.ts",
    {
      "@/lib/prisma": {
        __esModule: true,
        default: {
          task: {
            findMany: async (received) => {
              query = received;
              return rows;
            },
          },
        },
      },
    },
  );

  const result = await loaded.default({
    projectIds: [15],
    take: 15,
    searchQuery: "Mention",
  });

  assert.equal(query.relationLoadStrategy, "join");
  assert.equal(query.take, 15);
  assert.deepEqual(query.where.projectId, { in: [15] });
  assert.deepEqual(result, rows);
});

test("getRecentlyWorkedTasks joins relations and preserves returned tasks", async () => {
  const rows = [{ id: 8, title: "Recent task", projectId: 15 }];
  const projectWhere = { accessibleProjectIds: [15] };
  let query;
  const loaded = loadModule(
    "src/utils/controllers/tasks/getRecentlyWorkedTasks.ts",
    {
      "@/lib/prisma": {
        __esModule: true,
        default: {
          task: {
            findMany: async (received) => {
              query = received;
              return rows;
            },
          },
        },
      },
      "@/utils/controllers/projects/getAllIncludes": {
        getProjectWhere: () => projectWhere,
      },
    },
  );

  const result = await loaded.default({ userId: 985, projectIds: [15] });

  assert.equal(query.relationLoadStrategy, "join");
  assert.deepEqual(query.where.project, projectWhere);
  assert.deepEqual(result, { status: 200, json: rows });
});
