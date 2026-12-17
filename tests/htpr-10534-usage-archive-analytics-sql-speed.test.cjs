const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

function createSql() {
  const build = (strings, values) => {
    let text = "";
    const flatValues = [];
    strings.forEach((part, index) => {
      text += part;
      if (index >= values.length) return;
      const value = values[index];
      if (value && value.__sql) {
        text += value.text;
        flatValues.push(...value.values);
      } else {
        text += "?";
        flatValues.push(value);
      }
    });
    return { __sql: true, text, values: flatValues };
  };
  return {
    sql: build,
    empty: { __sql: true, text: "", values: [] },
  };
}

function teamUsageRoute({ useSql, rows, prisma } = {}) {
  const sql = createSql();
  const calls = { queries: [], teamFindMany: 0, usageGroupBy: 0 };
  const db = {
    team: {
      findMany: async () => {
        calls.teamFindMany += 1;
        return [{ id: "team-fallback" }];
      },
    },
    aiUsage: {
      groupBy: async () => {
        calls.usageGroupBy += 1;
        return [{ teamId: "team-fallback", _sum: { totalTokens: 7 } }];
      },
    },
    ...(useSql
      ? {
          $queryRaw: async (query) => {
            calls.queries.push(query);
            return rows;
          },
        }
      : {}),
    ...prisma,
  };
  if (useSql && !db.$queryRaw) {
    db.$queryRaw = async (query) => {
      calls.queries.push(query);
      return rows;
    };
  }
  const route = loadModule("src/app/api/settings/team-usage/route.ts", {
    "@prisma/client": { Prisma: sql },
    "@/lib/prisma": { default: db },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 42 }) },
    "../ai-usage/gatewayUsage": {
      gatewayBillingPeriodRange: () => ({ startDate: "2026-03-01", endDate: "2026-03-31" }),
    },
  });
  return { route, calls };
}

test("team usage GET collapses team and usage reads into one SQL query with a bigint sum", async () => {
  const { route, calls } = teamUsageRoute({
    useSql: true,
    rows: [
      { teamId: "team-1", total: 5000000000n },
      { teamId: "team-2", total: 12n },
    ],
  });

  const response = await route.GET();

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    usage: { "team-1": 5000000000, "team-2": 12 },
  });
  assert.equal(calls.queries.length, 1);
  assert.equal(calls.teamFindMany, 0);
  assert.equal(calls.usageGroupBy, 0);
  const query = calls.queries[0];
  assert.match(query.text, /COALESCE\(SUM\(u\."totalTokens"\), 0\)::bigint/);
  assert.match(query.text, /p\.status = 'Normal'::"Status"/);
  assert.match(query.text, /m\."projectId" = p\.id AND m\."userId" = \?/);
  assert.doesNotMatch(query.text, /::int\b/);
  assert.deepEqual(query.values, [42, 42, new Date("2026-03-01T00:00:00.000Z"), new Date("2026-03-31T23:59:59.999Z")]);
});

test("team usage GET falls back to Prisma reads when $queryRaw is absent", async () => {
  const { route, calls } = teamUsageRoute({ useSql: false });

  const response = await route.GET();

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { usage: { "team-fallback": 7 } });
  assert.equal(calls.queries.length, 0);
  assert.equal(calls.teamFindMany, 1);
  assert.equal(calls.usageGroupBy, 1);
});

function archivedMetaModule({ useSql, rows, prisma } = {}) {
  const sql = createSql();
  const calls = { queries: [], groupBy: 0, projectFindMany: 0 };
  const db = {
    task: {
      groupBy: async () => {
        calls.groupBy += 1;
        return [{ projectId: 8, _count: { _all: 4 } }];
      },
    },
    project: {
      findMany: async () => {
        calls.projectFindMany += 1;
        return [{ id: 8, name: "fallback-name", title: "Fallback" }];
      },
    },
    ...(useSql
      ? {
          $queryRaw: async (query) => {
            calls.queries.push(query);
            return rows;
          },
        }
      : {}),
    ...prisma,
  };
  if (useSql && !db.$queryRaw) {
    db.$queryRaw = async (query) => {
      calls.queries.push(query);
      return rows;
    };
  }
  const mod = loadModule("src/utils/controllers/tasks/getArchivedTasks.ts", {
    "@prisma/client": { Prisma: sql },
    "@/lib/prisma": { default: db },
  });
  return { tasksGetArchivedTasksMeta: mod.tasksGetArchivedTasksMeta, calls };
}

test("archived tasks meta collapses groupBy and project lookup into one SQL query", async () => {
  const { tasksGetArchivedTasksMeta, calls } = archivedMetaModule({
    useSql: true,
    rows: [
      { projectId: 10, name: "beta", count: 3 },
      { projectId: 20, name: "alpha", count: 3 },
      { projectId: 30, name: null, count: 1 },
    ],
  });

  const result = await tasksGetArchivedTasksMeta(985, 7, "active");

  assert.deepEqual(result, {
    status: 200,
    json: {
      total: 7,
      byProject: [
        { projectId: 20, name: "alpha", count: 3 },
        { projectId: 10, name: "beta", count: 3 },
        { projectId: 30, name: "Project 30", count: 1 },
      ],
    },
  });
  assert.equal(calls.queries.length, 1);
  assert.equal(calls.groupBy, 0);
  assert.equal(calls.projectFindMany, 0);
  const query = calls.queries[0];
  assert.match(query.text, /t\.status = 'Archive'::"Status"/);
  assert.match(query.text, /p\.status = 'Normal'::"Status"/);
  assert.match(query.text, /m\."agentId" IS NULL/);
  assert.match(query.text, /AND t\."projectId" = \?/);
  assert.deepEqual(query.values, [7, 985, 985]);
});

test("archived tasks meta SQL applies the archive board scope for archived boards", async () => {
  const { tasksGetArchivedTasksMeta, calls } = archivedMetaModule({
    useSql: true,
    rows: [],
  });

  const result = await tasksGetArchivedTasksMeta(985, null, "archive");

  assert.deepEqual(result, { status: 200, json: { total: 0, byProject: [] } });
  assert.equal(calls.queries.length, 1);
  assert.match(calls.queries[0].text, /p\.status = 'Archive'::"Status"/);
  assert.doesNotMatch(calls.queries[0].text, /t\."projectId" = \?/);
});

test("archived tasks meta falls back to Prisma reads when $queryRaw is absent", async () => {
  const { tasksGetArchivedTasksMeta, calls } = archivedMetaModule({ useSql: false });

  const result = await tasksGetArchivedTasksMeta(985, 7, "active");

  assert.deepEqual(result, {
    status: 200,
    json: { total: 4, byProject: [{ projectId: 8, name: "Fallback", count: 4 }] },
  });
  assert.equal(calls.queries.length, 0);
  assert.equal(calls.groupBy, 1);
  assert.equal(calls.projectFindMany, 1);
});

function analyticsRoute({ useSql, rows } = {}) {
  const sql = createSql();
  const calls = { queries: [], taskGroupBy: 0, agentFindMany: 0 };
  const db = {
    project: {
      findFirst: async () => ({
        id: 15,
        section: [{ section_title: "Done", isDone: true }],
      }),
    },
    task: {
      groupBy: async () => {
        calls.taskGroupBy += 1;
        return [
          { agentId: "agent-fallback", section: "Done", _count: { _all: 1 } },
          { agentId: "agent-fallback", section: "Todo", _count: { _all: 1 } },
        ];
      },
    },
    agent: {
      findMany: async () => {
        calls.agentFindMany += 1;
        return [{ id: "agent-fallback", displayName: "Fallback Agent" }];
      },
    },
    ...(useSql
      ? {
          $queryRaw: async (query) => {
            calls.queries.push(query);
            return rows;
          },
        }
      : {}),
  };
  const route = loadModule("src/app/api/mcp/agents/analytics/route.ts", {
    "@prisma/client": { Prisma: sql },
    "@/lib/prisma": { default: db },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 1 }, agentId: null, teamScope: null }),
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/doneColumns": {
      doneColumnTitles: () => ["Done"],
      isDoneColumn: (section, titles) => titles.includes(section),
    },
    "@/lib/mcp/boards/columnRole": { columnRole: () => "todo" },
  });
  return { route, calls };
}

test("MCP agent analytics collapses task groupBy and agent lookup into one SQL join", async () => {
  const { route, calls } = analyticsRoute({
    useSql: true,
    rows: [
      { agentId: "agent-a", section: "Done", displayName: "Agent A", count: 2 },
      { agentId: "agent-a", section: "Doing", displayName: "Agent A", count: 1 },
      { agentId: "agent-b", section: "Done", displayName: null, count: 2 },
    ],
  });

  const response = await route.GET(
    new NextRequest("https://app.hypertask.ai/api/mcp/agents/analytics?project_id=15&since=2026-02-01")
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    projectId: 15,
    agentCount: 2,
    fleet: [
      { agentId: "agent-a", displayName: "Agent A", tasksTotal: 3, tasksDone: 2, tasksOpen: 1 },
      { agentId: "agent-b", displayName: null, tasksTotal: 2, tasksDone: 2, tasksOpen: 0 },
    ],
  });
  assert.equal(calls.queries.length, 1);
  assert.equal(calls.taskGroupBy, 0);
  assert.equal(calls.agentFindMany, 0);
  const query = calls.queries[0];
  assert.match(query.text, /LEFT JOIN "Agent" a ON a\.id = t\."agentId"/);
  assert.match(query.text, /t\.status <> 'Deleted'::"Status"/);
  assert.match(query.text, /AND t\."agentId" IS NOT NULL/);
  assert.match(query.text, /AND t\."createdAt" >= \?/);
  assert.equal(query.values[0], 15);
  assert.deepEqual(query.values[1], new Date("2026-02-01"));
});

test("MCP agent analytics falls back to Prisma groupBy and agent lookup when $queryRaw is absent", async () => {
  const { route, calls } = analyticsRoute({ useSql: false });

  const response = await route.GET(
    new NextRequest("https://app.hypertask.ai/api/mcp/agents/analytics?project_id=15")
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    projectId: 15,
    agentCount: 1,
    fleet: [
      { agentId: "agent-fallback", tasksTotal: 2, tasksDone: 1, tasksOpen: 1, displayName: "Fallback Agent" },
    ],
  });
  assert.equal(calls.queries.length, 0);
  assert.equal(calls.taskGroupBy, 1);
  assert.equal(calls.agentFindMany, 1);
});
