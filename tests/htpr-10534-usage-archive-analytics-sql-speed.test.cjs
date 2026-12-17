const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const eq = (a, b) => assert.equal(a, b);
const deep = (a, b) => assert.deepEqual(a, b);
const match = (t, r) => assert.match(t, r);
const noMatch = (t, r) => assert.doesNotMatch(t, r);

function createSql() {
  const sql = (strings, ...values) => {
    let text = "";
    const flat = [];
    strings.forEach((part, i) => {
      text += part;
      if (i >= values.length) return;
      const value = values[i];
      if (value && value.__sql) { text += value.text; flat.push(...value.values); } else { text += "?"; flat.push(value); }
    });
    return { __sql: true, text, values: flat };
  };
  return { sql, empty: { __sql: true, text: "", values: [] } };
}

function withRaw(calls, rows, extra, useSql) {
  const db = { ...extra };
  if (useSql) db.$queryRaw = async (query) => (calls.queries.push(query), rows);
  return db;
}

function teamUsageRoute({ useSql, rows } = {}) {
  const sql = createSql();
  const calls = { queries: [], teamFindMany: 0, usageGroupBy: 0 };
  const db = withRaw(calls, rows, {
    team: { findMany: async () => (calls.teamFindMany++, [{ id: "team-fallback" }]) },
    aiUsage: { groupBy: async () => (calls.usageGroupBy++, [{ teamId: "team-fallback", _sum: { totalTokens: 7 } }]) },
  }, useSql);
  const route = loadModule("src/app/api/settings/team-usage/route.ts", {
    "@prisma/client": { Prisma: sql }, "@/lib/prisma": { default: db },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 42 }) },
    "../ai-usage/gatewayUsage": { gatewayBillingPeriodRange: () => ({ startDate: "2026-03-01", endDate: "2026-03-31" }) },
  });
  return { route, calls };
}

test("team usage GET collapses team and usage reads into one SQL query with a bigint sum", async () => {
  const { route, calls } = teamUsageRoute({ useSql: true, rows: [{ teamId: "team-1", total: 5000000000n }, { teamId: "team-2", total: 12n }] });
  const res = await route.GET();
  eq(res.status, 200); deep(await res.json(), { usage: { "team-1": 5000000000, "team-2": 12 } });
  eq(calls.queries.length, 1); eq(calls.teamFindMany, 0); eq(calls.usageGroupBy, 0);
  const q = calls.queries[0];
  match(q.text, /COALESCE\(SUM\(u\."totalTokens"\), 0\)::bigint/); match(q.text, /p\.status = 'Normal'::"Status"/);
  match(q.text, /m\."projectId" = p\.id AND m\."userId" = \?/); noMatch(q.text, /::int\b/);
  deep(q.values, [42, 42, new Date("2026-03-01T00:00:00.000Z"), new Date("2026-03-31T23:59:59.999Z")]);
});

test("team usage GET falls back to Prisma reads when $queryRaw is absent", async () => {
  const { route, calls } = teamUsageRoute({ useSql: false });
  const res = await route.GET();
  eq(res.status, 200); deep(await res.json(), { usage: { "team-fallback": 7 } });
  eq(calls.queries.length, 0); eq(calls.teamFindMany, 1); eq(calls.usageGroupBy, 1);
});

function archivedMetaModule({ useSql, rows } = {}) {
  const sql = createSql();
  const calls = { queries: [], groupBy: 0, projectFindMany: 0 };
  const db = withRaw(calls, rows, {
    task: { groupBy: async () => (calls.groupBy++, [{ projectId: 8, _count: { _all: 4 } }]) },
    project: { findMany: async () => (calls.projectFindMany++, [{ id: 8, name: "fallback-name", title: "Fallback" }]) },
  }, useSql);
  const { tasksGetArchivedTasksMeta } = loadModule("src/utils/controllers/tasks/getArchivedTasks.ts", { "@prisma/client": { Prisma: sql }, "@/lib/prisma": { default: db } });
  return { tasksGetArchivedTasksMeta, calls };
}

test("archived tasks meta collapses groupBy and project lookup into one SQL query", async () => {
  const { tasksGetArchivedTasksMeta: meta, calls } = archivedMetaModule({ useSql: true, rows: [{ projectId: 10, name: "beta", count: 3 }, { projectId: 20, name: "alpha", count: 3 }, { projectId: 30, name: null, count: 1 }] });
  deep(await meta(985, 7, "active"), { status: 200, json: { total: 7, byProject: [
    { projectId: 20, name: "alpha", count: 3 }, { projectId: 10, name: "beta", count: 3 }, { projectId: 30, name: "Project 30", count: 1 }] } });
  eq(calls.queries.length, 1); eq(calls.groupBy, 0); eq(calls.projectFindMany, 0);
  const q = calls.queries[0];
  match(q.text, /t\.status = 'Archive'::"Status"/); match(q.text, /p\.status = 'Normal'::"Status"/);
  match(q.text, /m\."agentId" IS NULL/); match(q.text, /AND t\."projectId" = \?/);
  deep(q.values, [7, 985, 985]);
});

test("archived tasks meta SQL applies the archive board scope for archived boards", async () => {
  const { tasksGetArchivedTasksMeta: meta, calls } = archivedMetaModule({ useSql: true, rows: [] });
  deep(await meta(985, null, "archived"), { status: 200, json: { total: 0, byProject: [] } });
  eq(calls.queries.length, 1);
  match(calls.queries[0].text, /p\.status = 'Archive'::"Status"/); noMatch(calls.queries[0].text, /t\."projectId" = \?/);
});

test("archived tasks meta SQL matches all non-Deleted boards", async () => {
  const { tasksGetArchivedTasksMeta: meta, calls } = archivedMetaModule({ useSql: true, rows: [] });
  await meta(985, null, "all");
  match(calls.queries[0].text, /p\.status <> 'Deleted'::"Status"/);
});

test("archived tasks meta falls back to Prisma reads when $queryRaw is absent", async () => {
  const { tasksGetArchivedTasksMeta: meta, calls } = archivedMetaModule({ useSql: false });
  deep(await meta(985, 7, "active"), { status: 200, json: { total: 4, byProject: [{ projectId: 8, name: "Fallback", count: 4 }] } });
  eq(calls.queries.length, 0); eq(calls.groupBy, 1); eq(calls.projectFindMany, 1);
});

function analyticsRoute({ useSql, rows } = {}) {
  const sql = createSql();
  const calls = { queries: [], taskGroupBy: 0, agentFindMany: 0 };
  const db = withRaw(calls, rows, {
    project: { findFirst: async () => ({ id: 15, section: [{ section_title: "Done", isDone: true }] }) },
    task: { groupBy: async () => (calls.taskGroupBy++, [{ agentId: "agent-fallback", section: "Done", _count: { _all: 1 } }, { agentId: "agent-fallback", section: "Todo", _count: { _all: 1 } }]) },
    agent: { findMany: async () => (calls.agentFindMany++, [{ id: "agent-fallback", displayName: "Fallback Agent" }]) },
  }, useSql);
  const route = loadModule("src/app/api/mcp/agents/analytics/route.ts", {
    "@prisma/client": { Prisma: sql }, "@/lib/prisma": { default: db },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (handler) => handler, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ({ user: { id: 1 }, agentId: null, teamScope: null }) },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/mcp/boards/columnRole": { columnRole: () => "todo" },
    "@/lib/doneColumns": { doneColumnTitles: () => ["Done"], isDoneColumn: (section, titles) => titles.includes(section) },
  });
  return { route, calls };
}

test("MCP agent analytics collapses task groupBy and agent lookup into one SQL join", async () => {
  const { route, calls } = analyticsRoute({ useSql: true, rows: [{ agentId: "agent-a", section: "Done", displayName: "Agent A", count: 2 }, { agentId: "agent-a", section: "Doing", displayName: "Agent A", count: 1 }, { agentId: "agent-b", section: "Done", displayName: null, count: 2 }] });
  const res = await route.GET(new NextRequest("https://app.hypertask.ai/api/mcp/agents/analytics?project_id=15&since=2026-02-01"));
  eq(res.status, 200);
  deep(await res.json(), { success: true, projectId: 15, agentCount: 2, fleet: [
    { agentId: "agent-a", displayName: "Agent A", tasksTotal: 3, tasksDone: 2, tasksOpen: 1 }, { agentId: "agent-b", displayName: null, tasksTotal: 2, tasksDone: 2, tasksOpen: 0 }] });
  eq(calls.queries.length, 1); eq(calls.taskGroupBy, 0); eq(calls.agentFindMany, 0);
  const q = calls.queries[0];
  match(q.text, /LEFT JOIN "Agent" a ON a\.id = t\."agentId"/); match(q.text, /t\.status <> 'Deleted'::"Status"/);
  match(q.text, /AND t\."agentId" IS NOT NULL/); match(q.text, /AND t\."createdAt" >= \?/);
  eq(q.values[0], 15); deep(q.values[1], new Date("2026-02-01"));
});

test("MCP agent analytics falls back to Prisma groupBy and agent lookup when $queryRaw is absent", async () => {
  const { route, calls } = analyticsRoute({ useSql: false });
  const res = await route.GET(new NextRequest("https://app.hypertask.ai/api/mcp/agents/analytics?project_id=15"));
  eq(res.status, 200);
  deep(await res.json(), { success: true, projectId: 15, agentCount: 1, fleet: [{ agentId: "agent-fallback", tasksTotal: 2, tasksDone: 1, tasksOpen: 1, displayName: "Fallback Agent" }] });
  eq(calls.queries.length, 0); eq(calls.taskGroupBy, 1); eq(calls.agentFindMany, 1);
});
