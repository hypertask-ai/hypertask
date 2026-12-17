const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const person = (id, displayName) => ({
  id, displayName, email: `${displayName.toLowerCase()}@test`,
  members: [], tasks: [], assignees: [],
});
const response = () => {
  const result = { statusCode: 200, body: null };
  const res = {
    status(code) { result.statusCode = code; return res; },
    json(body) { result.body = body; return res; },
  };
  return { res, result };
};
function createValuesHandler(prisma) {
  return load("src/pages/api/search/values.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({ ownerId: 6 }) },
    "@/lib/prisma": { default: prisma },
  }).default;
}
const sqlText = (query) => (query && typeof query.sql === "string" ? query.sql : String(query));
const sqlValues = (query) => (query && Array.isArray(query.values) ? query.values : []);

test("values commenter resolves scoped ids in one UNION and queries users by id", async () => {
  const rawQueries = [];
  const userCalls = [];
  const prisma = {
    project: { findMany: async () => [{ id: 7, title: "Visible" }] },
    $queryRaw: async (query) => {
      rawQueries.push(query);
      return [{ id: 1 }, { id: 1 }, { id: 2 }];
    },
    task: { findMany: async () => [] },
    assignees: { findMany: async () => [] },
    user: {
      findMany: (args) => {
        userCalls.push(args);
        return Promise.resolve([]);
      },
    },
  };
  const { res, result } = response();
  await createValuesHandler(prisma)({ method: "GET", headers: {}, query: { operator: "commenter", value: "al", boardId: "7" } }, res);
  assert.equal(result.statusCode, 200);
  assert.equal(rawQueries.length, 1);
  const sql = sqlText(rawQueries[0]);
  for (const fragment of ["\"Member\"", "\"Task\"", "\"Assignees\"", "\"Comment\"", 'c."creatorId"', '\'Normal\'::"Status"']) {
    assert.ok(sql.includes(fragment), fragment);
  }
  assert.ok(userCalls.length > 0);
  assert.ok(userCalls.every((args) => args.where.AND[0].id?.in?.toString() === "1,2"));
  assert.ok(userCalls.every((args) => !JSON.stringify(args.where).includes('"OR":[{"members"') && !JSON.stringify(args.where).includes('"comments":{"some"')));
  assert.deepEqual(result.body, { candidates: [] });
});

test("values short-circuits with no eligible ids before people reads", async () => {
  let userCalls = 0;
  let taskCalls = 0;
  let assigneeCalls = 0;
  const prisma = {
    project: { findMany: async () => [{ id: 7, title: "Visible" }] },
    $queryRaw: async () => [],
    task: { findMany: async () => { taskCalls += 1; return []; } },
    assignees: { findMany: async () => { assigneeCalls += 1; return []; } },
    user: { findMany: async () => { userCalls += 1; return [person(1, "Alice")]; } },
  };
  const { res, result } = response();
  await createValuesHandler(prisma)({ method: "GET", headers: {}, query: { operator: "commenter", value: "al", boardId: "7" } }, res);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body, { candidates: [] });
  assert.equal(userCalls, 0);
  assert.equal(taskCalls, 0);
  assert.equal(assigneeCalls, 0);
});

test("values assignee UNION omits the commenter branch", async () => {
  const rawQueries = [];
  const prisma = {
    project: { findMany: async () => [{ id: 7, title: "Visible" }] },
    $queryRaw: async (query) => {
      rawQueries.push(query);
      return [{ id: 1 }];
    },
    task: { findMany: async () => [] },
    assignees: { findMany: async () => [] },
    user: { findMany: async () => [] },
  };
  const { res, result } = response();
  await createValuesHandler(prisma)({ method: "GET", headers: {}, query: { operator: "assignee", value: "al", boardId: "7" } }, res);
  assert.equal(result.statusCode, 200);
  assert.equal(rawQueries.length, 1);
  assert.equal(sqlText(rawQueries[0]).includes("\"Comment\""), false);
});

function createRankedSearch(prisma) {
  return load("src/lib/search/rankedWhere.ts", {
    "@/utils/controllers/turbopuffer/turbopufferHelper": {
      searchPreviewText: (text) => text,
      searchComments: async () => [],
      searchTasks: async () => [],
    },
    "@/lib/prisma": { default: prisma },
    "@/lib/doneColumns": { isDoneByName: () => false },
  }).rankedSearchWhere;
}

test("ranked comment mode strips redundant positive comment task groups and batches latest comments", async () => {
  const rawQueries = [];
  const groupByCalls = [];
  const findFirstCalls = [];
  const createdAt = [new Date("2026-10-05T00:00:00.000Z"), new Date("2026-10-04T00:00:00.000Z")];
  const prisma = {
    comment: {
      findFirst: async (args) => { findFirstCalls.push(args); return null; },
      groupBy: async (args) => {
        groupByCalls.push(args);
        return [{ taskId: 11 }, { taskId: 10 }];
      },
    },
    $queryRaw: async (query) => {
      rawQueries.push(query);
      return [
        { id: 21, taskId: 11, commentText: "Latest needle alpha", text: "", createdAt: createdAt[0], creatorDisplayName: "Alice", creatorEmail: "alice@test" },
        { id: 20, taskId: 10, commentText: null, text: "Latest needle beta", createdAt: createdAt[1], creatorDisplayName: null, creatorEmail: "bob@test" },
      ];
    },
  };
  const rankedSearchWhere = createRankedSearch(prisma);
  const parsed = { text: "", filters: { commenter: [{ value: "1", negated: false }, { value: "2", negated: true }] } };
  const result = await rankedSearchWhere(parsed, [7], "Normal");
  assert.equal(groupByCalls.length, 1);
  assert.equal(findFirstCalls.length, 0);
  const positiveGroup = (entry) => entry && typeof entry === "object" && Array.isArray(entry.OR) && entry.OR.length > 0 &&
    entry.OR.every((branch) => branch && typeof branch === "object" && Object.keys(branch).join() === "comments" && branch.comments?.some);
  const stripped = groupByCalls[0].where.task.AND[0];
  assert.equal(stripped.AND.some(positiveGroup), false);
  assert.ok(stripped.AND.some((entry) => entry.NOT?.comments?.some?.OR?.some((branch) => branch.creatorId === 2)));
  assert.ok(result.where.AND.some(positiveGroup));
  assert.equal(rawQueries.length, 1);
  const sql = sqlText(rawQueries[0]);
  assert.ok(sql.includes("CROSS JOIN LATERAL"));
  assert.ok(sql.includes("UNNEST"));
  assert.ok(sql.includes("ORDER BY p.ord ASC"));
  assert.deepEqual(result.rankedIds, [11, 10]);
  const first = result.commentById.get(11);
  assert.equal(first.id, 21);
  assert.equal(first.commentText, "Latest needle alpha");
  assert.equal(first.creatorName, "Alice");
  assert.equal(first.createdAt, createdAt[0]);
  const second = result.commentById.get(10);
  assert.equal(second.id, 20);
  assert.equal(second.commentText, "Latest needle beta");
  assert.equal(second.creatorName, "bob@test");
  assert.equal(second.createdAt, createdAt[1]);
});

test("ranked comment mode phrase negation emits coalesce not on the single batched query", async () => {
  const rawQueries = [];
  const prisma = {
    comment: {
      findFirst: async () => null,
      groupBy: async () => [{ taskId: 11 }],
    },
    $queryRaw: async (query) => {
      rawQueries.push(query);
      return [];
    },
  };
  const rankedSearchWhere = createRankedSearch(prisma);
  const parsed = {
    text: "hello",
    filters: {
      commenter: [{ value: "1", negated: false }],
      phrase: [{ value: "login page", negated: true }],
    },
  };
  await rankedSearchWhere(parsed, [7], "Normal");
  assert.equal(rawQueries.length, 1);
  const sql = sqlText(rawQueries[0]);
  assert.ok(sql.includes("CROSS JOIN LATERAL"));
  assert.ok(sql.includes("NOT (COALESCE(c.\"commentText\", '') ILIKE"));
  assert.ok(sql.includes("COALESCE(c.text, '') ILIKE"));
  assert.equal(sql.includes("ESCAPE"), false);
  const values = sqlValues(rawQueries[0]);
  assert.ok(values.includes("%login page%"));
  assert.ok(values.includes("%hello%"));
});

test("ranked comment mode falls back to Prisma findFirst when text or phrases contain LIKE metacharacters", async () => {
  for (const filters of [
    { commenter: [{ value: "1", negated: false }] },
    { commenter: [{ value: "1", negated: false }], phrase: [{ value: "release_notes", negated: false }] },
    { commenter: [{ value: "1", negated: false }], phrase: [{ value: "50%_off", negated: true }] },
    { commenter: [{ value: "1", negated: false }], phrase: [{ value: "back\\slash", negated: false }] },
  ]) {
    const rawQueries = [];
    const findFirstCalls = [];
    const groupByCalls = [];
    const prisma = {
      comment: {
        findFirst: (args) => {
          findFirstCalls.push(args);
          if (args.where.taskId === undefined) return Promise.resolve(null);
          return Promise.resolve({
            id: 21, taskId: args.where.taskId, commentText: "Latest needle", text: "",
            createdAt: new Date("2026-10-05T00:00:00.000Z"),
            creator: { displayName: "Alice", email: "alice@test" },
          });
        },
        groupBy: async (args) => {
          groupByCalls.push(args);
          return [{ taskId: 11 }];
        },
      },
      $queryRaw: async (query) => {
        rawQueries.push(query);
        return [];
      },
    };
    const rankedSearchWhere = createRankedSearch(prisma);
    const text = filters.phrase && !filters.phrase.some(({ value }) => value === "release_notes") ? "hello" : "release_notes";
    await rankedSearchWhere({ text, filters }, [7], "Normal");
    assert.equal(rawQueries.length, 0);
    assert.equal(groupByCalls.length, 1);
    assert.equal(findFirstCalls.length, 1);
    assert.deepEqual(findFirstCalls[0].where, { ...groupByCalls[0].where, taskId: 11 });
  }
});

test("searchDocuments joins task relations on primary and fallback reads", async () => {
  const taskCalls = [];
  const row = {
    id: 101, projectId: 15, ticketNumber: "HTPR-101", title: "Task",
    description_: { content: "text" }, status: "Normal",
    updatedAt: new Date("2026-01-02T00:00:00.000Z"), uniqueIndex: 101,
    project: { title: "Board" }, userId: 6,
    user: { displayName: "Person", email: "person@test" },
    assignees: [], taskLabels: [],
  };
  const prisma = {
    project: { findMany: async () => [{ id: 15 }] },
    task: {
      findMany: (args) => {
        taskCalls.push(args);
        return Promise.resolve(args.where.id ? [row] : []);
      },
    },
  };
  const { searchDocuments } = load("src/utils/controllers/search/searchDocuments.ts", {
    "@/lib/search/operators": { MAX_SEARCH_OPERATOR_CLAUSES: 10, searchOperatorClauseCount: () => 0 },
    "@/lib/search/serverOperators": { parseSearchWithChipNames: async () => ({ text: "", filters: { board: [{ value: "15", negated: false }] } }) },
    "@/lib/search/rankedWhere": {
      rankedSearchWhere: async () => ({
        where: { projectId: { in: [15] } }, rankedIds: [101],
        descriptionById: new Map(), commentById: new Map(), partial: false, commentMode: false,
      }),
    },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/search/document": { turbopufferGetDocuments: async () => ({ status: 200 }) },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { searchPreviewText: (text) => text },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  });
  const result = await searchDocuments(6, "board:15", [15], "Normal");
  assert.equal(result.status, 200);
  assert.equal(taskCalls.length, 2);
  assert.ok(taskCalls.every((args) => args.relationLoadStrategy === "join"));
});
