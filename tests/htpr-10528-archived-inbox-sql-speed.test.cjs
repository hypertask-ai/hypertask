const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const session = { userId: 17, source: "legacy", needsBridge: true };
const sqlText = (query) =>
  query && typeof query.sql === "string" ? query.sql : String(query);
const sqlValues = (query) =>
  query && Array.isArray(query.values) ? query.values : [];

function routeFor(prisma) {
  return load("src/lib/api/notification-writes/archived-read.ts", {
    "@/lib/auth/agentScope": {
      withAgentScopeRequest: (_request, run) => run(),
      prepareAgentScope: async () => {},
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/notifications/getAll": {
      notificationInboxInclude: () => ({}),
    },
  }).GET;
}

async function call(handler, query) {
  const request = {
    headers: new Headers(),
    method: "GET",
    url: "https://app.hypertask.ai/api/notifications/getAllInbox",
    query,
    json: async () => query,
  };
  const response = await handler(request, session);
  return { status: response.status, body: await response.json() };
}

test("default archived list selects top distinct ids in SQL and loads them by id with join", async () => {
  const rawQueries = [];
  const notificationCalls = [];
  const rows = [{ id: 5 }, { id: 3 }];
  const prisma = {
    $queryRaw: async (query) => {
      rawQueries.push(query);
      return rows;
    },
    notification: {
      findMany: async (args) => {
        notificationCalls.push(args);
        return rows;
      },
    },
  };
  const result = await call(routeFor(prisma), { boardScope: "active" });

  assert.equal(result.status, 200);
  assert.deepEqual(result.body, rows);
  assert.equal(rawQueries.length, 1);
  const sql = sqlText(rawQueries[0]);
  assert.ok(sql.includes('SELECT DISTINCT ON (n."type", n."taskId")'));
  assert.ok(sql.includes("NOT EXISTS"));
  assert.ok(sql.includes('"Reminder"'));
  assert.ok(sql.includes("LIMIT"));
  assert.ok(sql.includes(`'Normal'::"Status"`));
  assert.ok(sqlValues(rawQueries[0]).includes(17));
  assert.ok(sqlValues(rawQueries[0]).includes(50));
  assert.equal(notificationCalls.length, 1);
  assert.equal(notificationCalls[0].relationLoadStrategy, "join");
  assert.deepEqual(notificationCalls[0].where, { id: { in: [5, 3] } });
  assert.equal(notificationCalls[0].distinct, undefined);
  assert.equal(notificationCalls[0].take, undefined);
});

test("default archived list short-circuits empty SQL results before finding notifications", async () => {
  let rawCalls = 0;
  let findManyCalls = 0;
  const prisma = {
    $queryRaw: async () => {
      rawCalls += 1;
      return [];
    },
    notification: {
      findMany: async () => {
        findManyCalls += 1;
        return [];
      },
    },
  };
  const result = await call(routeFor(prisma), {});

  assert.equal(result.status, 200);
  assert.deepEqual(result.body, []);
  assert.equal(rawCalls, 1);
  assert.equal(findManyCalls, 0);
});

test("cursor and query parameters fall back to Prisma distinct findMany", async () => {
  for (const query of [{ cursor: "9" }, { q: "  hello  " }]) {
    let rawCalls = 0;
    const findManyCalls = [];
    const prisma = {
      $queryRaw: async () => {
        rawCalls += 1;
        return [{ id: 1 }];
      },
      notification: {
        findMany: async (args) => {
          findManyCalls.push(args);
          return [];
        },
      },
    };
    const result = await call(routeFor(prisma), query);

    assert.equal(result.status, 200);
    assert.equal(rawCalls, 0);
    assert.equal(findManyCalls.length, 1);
    assert.deepEqual(findManyCalls[0].distinct, ["type", "taskId"]);
    if (query.cursor) {
      assert.deepEqual(findManyCalls[0].cursor, { id: 9 });
      assert.equal(findManyCalls[0].skip, 1);
    } else {
      assert.deepEqual(findManyCalls[0].where.task.title, {
        contains: "hello",
        mode: "insensitive",
      });
    }
  }
});

test("meta mode uses one grouped SQL query and sorts by count then name", async () => {
  const rawQueries = [];
  let groupByCalls = 0;
  let taskFindManyCalls = 0;
  const prisma = {
    $queryRaw: async (query) => {
      rawQueries.push(query);
      return [
        { projectId: 20, name: "beta", count: 2 },
        { projectId: 10, name: "Alpha", count: 2 },
        { projectId: 30, name: "Gamma", count: 5 },
      ];
    },
    notification: {
      groupBy: async () => {
        groupByCalls += 1;
        return [];
      },
    },
    task: {
      findMany: async () => {
        taskFindManyCalls += 1;
        return [];
      },
    },
  };
  const result = await call(routeFor(prisma), {
    mode: "meta",
    projectId: "10",
    boardScope: "archived",
  });

  assert.equal(result.status, 200);
  assert.equal(rawQueries.length, 1);
  const sql = sqlText(rawQueries[0]);
  assert.ok(sql.includes('COUNT(DISTINCT (n."type", n."taskId"))'));
  assert.ok(sql.includes("GROUP BY p.id, p.title, p.name"));
  assert.ok(sql.includes('AND p.status = \'Archive\'::"Status"'));
  assert.ok(sql.includes('"Reminder"'));
  assert.ok(sqlValues(rawQueries[0]).includes(17));
  assert.ok(sqlValues(rawQueries[0]).includes(10));
  assert.equal(groupByCalls, 0);
  assert.equal(taskFindManyCalls, 0);
  assert.deepEqual(result.body, {
    total: 9,
    byProject: [
      { projectId: 30, name: "Gamma", count: 5 },
      { projectId: 10, name: "Alpha", count: 2 },
      { projectId: 20, name: "beta", count: 2 },
    ],
  });
});

test("raw archived list and meta queries exclude trashed tasks", async () => {
  for (const query of [{}, { mode: "meta" }]) {
    const rawQueries = [];
    const prisma = {
      $queryRaw: async (sql) => {
        rawQueries.push(sql);
        return [];
      },
      notification: { findMany: async () => [] },
    };
    const result = await call(routeFor(prisma), query);

    assert.equal(result.status, 200);
    assert.equal(rawQueries.length, 1);
    assert.ok(sqlText(rawQueries[0]).includes(`t.status <> 'Deleted'::"Status"`));
  }
});

test("meta mode without raw queries keeps grouped fallback and joins task boards", async () => {
  const groupByCalls = [];
  const taskCalls = [];
  const prisma = {
    notification: {
      groupBy: async (args) => {
        groupByCalls.push(args);
        return [
          { type: "Comment", taskId: 42 },
          { type: "Mention", taskId: 42 },
        ];
      },
    },
    task: {
      findMany: async (args) => {
        taskCalls.push(args);
        return [
          {
            id: 42,
            projectId: 15,
            project: { id: 15, name: "Board", title: null },
          },
        ];
      },
    },
  };

  const result = await call(routeFor(prisma), { mode: "meta" });

  assert.equal(result.status, 200);
  assert.equal(groupByCalls.length, 1);
  assert.equal(taskCalls.length, 1);
  assert.equal(taskCalls[0].relationLoadStrategy, "join");
  assert.deepEqual(result.body, {
    total: 2,
    byProject: [{ projectId: 15, name: "Board", count: 2 }],
  });
});
