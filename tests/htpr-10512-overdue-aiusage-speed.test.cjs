const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const NOW = new Date("2026-09-16T15:30:00.000Z");
const USER_ID = 7;
const taskFixture = {
  id: 1, projectId: 1, status: "Normal", userId: 8, section: "Doing", sectionId: null,
  title: "Task", deletedAt: null, dueDate: new Date("2020-01-01T00:00:00Z"),
  createdAt: "2020-01-01T00:00:00Z", updatedAt: "2020-01-01T00:00:00Z",
  project: { id: 1, title: "Board", uniqueIdentifier: "BOARD", timeTrackingEnabled: false, stalenessEnabled: false, staleWarnDays: null, staleHotDays: null },
  priority: null, estimate: null, assignees: [], taskLabels: [], customFieldValues: [],
  savedContent: [], _count: { comments: 0 }, notifications: [],
};
function loadOverdue() {
  const calls = { task: [] };
  const prisma = {
    project: { findMany: async () => [{ id: 1 }] },
    task: { findMany: async (args) => (calls.task.push(args), args.select?.id ? [] : [taskFixture]) },
    section: { findMany: async () => [] },
  };
  const loaded = loadModule("src/utils/controllers/tasks/myTasksOverdueCounts.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/lib/timeTracking": { listRunning: async () => [] },
    "../projects/getAllMinimal": { extraMinimalProjectWhere: (userId) => ({ ownerId: userId }) },
  });
  return { ...loaded, calls };
}

const view = (id, config) => ({ id, name: `View ${id}`, position: id, isDefault: false, config });
test("overdue counts trim scopes and heavy relations for plain default views", async () => {
  const { getMyTasksOverdueCounts, calls } = loadOverdue();
  await getMyTasksOverdueCounts({ userId: USER_ID, views: [view(10, { scopes: ["assigned"], filters: {} })], snoozeEnabled: false, applyFilterSettings: true, now: NOW, timeZone: "UTC" });
  const main = calls.task.find((args) => !args.select);
  assert.equal(main.where.AND[1].OR.length, 1);
  assert.equal(JSON.stringify(main.where.AND[1].OR).includes("followers"), false);
  assert.ok(main.include.project);
  assert.ok(main.include.assignees);
  for (const key of ["priority", "estimate", "description_", "taskLabels", "customFieldValues", "savedContent", "_count", "notifications"]) {
    assert.equal(key in main.include, false, key);
  }
  assert.equal(calls.task.filter((args) => args.select).length, 0);
});
test("overdue counts keep watching, mentioned and rich relations when needed", async () => {
  const { getMyTasksOverdueCounts, calls } = loadOverdue();
  await getMyTasksOverdueCounts({ userId: USER_ID, views: [view(11, { scopes: ["assigned", "watching", "mentioned"], filters: { priorityIds: [1] } })], snoozeEnabled: false, applyFilterSettings: true, now: NOW, timeZone: "UTC" });
  const main = calls.task.find((args) => !args.select);
  assert.equal(main.where.AND[1].OR.length, 3);
  assert.equal(JSON.stringify(main.where.AND[1].OR).includes("followers"), true);
  assert.ok(main.include.priority);
  assert.ok(main.include.description_);
  assert.equal(calls.task.filter((args) => args.select).length, 2);
});
function loadUsage(withRaw) {
  const counts = { raw: 0, groupBy: 0, project: 0, task: 0, agent: 0 };
  let sql = "";
  const prisma = {
    team: { findUnique: async () => ({ googleAccount: { userId: 7 }, googleAccountId: null }) },
    aiUsage: {
      groupBy: async () => ((counts.groupBy += 1), []),
      ...(withRaw ? { $queryRaw: async (strings) => (counts.raw += 1, sql = strings.join(" "), [{ grouping: 31, feature: "chat", projectId: null, taskId: null, agentId: null, provider: null, model: null, totalTokens: 4 }]) } : {}),
    },
    project: { findMany: async () => ((counts.project += 1), []) },
    task: { findMany: async () => ((counts.task += 1), []) },
    agent: { findMany: async () => ((counts.agent += 1), []) },
    user: { findMany: async () => [] },
  };
  const route = loadModule("src/app/api/settings/ai-usage/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ status: init.status ?? 200, body }) } },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 7, accountId: null }) },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/teams/hasTeamOwnerOrProjectAdminAccess": { default: async () => true },
    "@/app/api/ai/_lib/byokKeys": { getTeamGatewayFunding: async () => ({ source: "managed", apiKey: "key" }) },
    "@/app/api/ai/_lib/planAllowancePolicy": { resolveTeamAllowancePolicy: async () => ({ mode: "legacy" }) },
    "@/app/api/ai/_lib/planGate": { storePlanIdForProject: async () => "Pro" },
    "@/app/api/ai/_lib/sharedAllowance": { billedCostEnabled: async () => false, teamAllowanceSnapshot: async () => undefined },
    "@/lib/aiAllowancePolicy": { teamAiAllowanceUsd: () => 5 },
    "./gatewayUsage": { gatewayBillingPeriodRange: () => ({ startDate: "2026-12-01", endDate: "2026-12-31" }), aggregateGatewayTeamUsage: () => ({ totalCost: 0 }), aggregateGatewaySystemSpend: () => 0, buildDisplayModelUsage: () => [], aggregateGatewayByModel: () => [], buildGatewayMemberSpendRows: () => [] },
  });
  return { route, counts, sql: () => sql };
}
async function readUsage(withRaw) {
  const originalFetch = global.fetch;
  global.fetch = async () => Response.json({ results: [] }, { status: 200 });
  try {
    const harness = loadUsage(withRaw);
    const res = await harness.route.GET({ url: "https://example.test/api/settings/ai-usage?teamId=team" });
    return { ...harness, res };
  } finally {
    global.fetch = originalFetch;
  }
}
test("ai usage uses one grouping sets query and skips empty lookups", async () => {
  const { counts, sql, res } = await readUsage(true);
  assert.equal(res.status, 200);
  assert.equal(counts.raw, 1);
  assert.equal(counts.groupBy, 0);
  assert.match(sql(), /GROUPING SETS/);
  assert.match(sql(), /GROUPING\(feature, "projectId", "taskId", "agentId", provider, model\)/);
  assert.deepEqual([counts.project, counts.task, counts.agent], [0, 0, 0]);
  assert.deepEqual(res.body.features, [{ label: "chat", pct: 100 }]);
});
test("ai usage falls back to five groupBys without raw queries", async () => {
  const { counts, res } = await readUsage(false);
  assert.equal(res.status, 200);
  assert.equal(counts.raw, 0);
  assert.equal(counts.groupBy, 5);
  assert.deepEqual([counts.project, counts.task, counts.agent], [0, 0, 0]);
});
