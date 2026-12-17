const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

function loadCalendarRoute(calendarViews) {
  let txCalls = 0;
  let accessCalls = 0;
  const prisma = {
    userSetting: { findUnique: async () => ({ calendarViews }), updateMany: async () => ({}) },
    $transaction: async (fn) => {
      txCalls += 1;
      return fn({
        userSetting: { findUnique: async () => ({ calendarViews }), updateMany: async () => ({}) },
        calendar_View: { createMany: async () => ({}) },
      });
    },
    calendar_View: { findMany: async () => [] },
  };
  const route = loadModule("src/app/api/calendar/views/route.ts", {
    "next/server": { NextResponse: { json: Response.json } },
    "@prisma/client": { Prisma: { DbNull: null, InputJsonValue: {} } },
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/models/Calendar/model": { isCalendarViewsPreference: (v) => Boolean(v && Array.isArray(v.views)) },
    "@/models/Calendar/visibility": { isCalendarViewVisibleToViewer: () => true },
    "./_lib": {
      calendarViewSelect: {},
      canAccessEveryCalendarProject: () => true,
      getAccessibleCalendarProjectIds: async () => ((accessCalls += 1), [1]),
      serializeCalendarView: (v) => v,
    },
    "./_schemas": { calendarViewFields: {} },
  });
  return { GET: route.GET, txCalls: () => txCalls, accessCalls: () => accessCalls };
}

function loadPresence(prisma) {
  class RefusalError extends Error {
    constructor(o) { super(o.message); this.status = o.status; this.reason = o.reason; this.field = o.field; }
  }
  return loadModule("src/lib/mcp/agents/presence.ts", {
    "@/lib/api/refusal": { RefusalError },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  });
}

test("calendar views GET skips migration transaction when no legacy views exist", async () => {
  for (const calendarViews of [null, { views: [] }]) {
    const route = loadCalendarRoute(calendarViews);
    const res = await route.GET({ headers: new Headers() });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { success: true, views: [] });
    assert.equal(route.txCalls(), 0);
    assert.equal(route.accessCalls(), 1);
  }
});

test("calendar views GET opens migration transaction when legacy views exist", async () => {
  const route = loadCalendarRoute({
    views: [{ id: "v1", title: "Legacy", checkedProjects: [], taskFilters: {}, settings: {}, sort: null }],
  });
  const res = await route.GET({ headers: new Headers() });
  assert.equal(res.status, 200);
  assert.equal(route.txCalls(), 1);
  assert.equal(route.accessCalls(), 1);
});

test("getTeamAgentPresence skips empty project queries and trusts verified teams", async () => {
  const calls = { team: 0, project: 0, session: 0, lease: 0 };
  const prisma = {
    team: { findUnique: async () => ((calls.team += 1), { id: "team-1", googleAccountId: "acc" }) },
    project: { findMany: async () => ((calls.project += 1), []) },
    taskSession: { findMany: async () => ((calls.session += 1), []) },
    taskLease: { findMany: async () => ((calls.lease += 1), []) },
  };
  const { getTeamAgentPresence } = loadPresence(prisma);
  assert.deepEqual(await getTeamAgentPresence("team-1", { userId: 7 }, { teamVerified: true }), []);
  assert.deepEqual(calls, { team: 0, project: 1, session: 0, lease: 0 });
});

test("getTeamAgentPresence runs session and lease reads in parallel with join loading", async () => {
  const started = [];
  let sessionFirst = false;
  let sessionArgs;
  let leaseArgs;
  const prisma = {
    team: { findUnique: async () => { throw new Error("unexpected team lookup"); } },
    project: { findMany: async () => [{ id: 11 }] },
    taskSession: {
      findMany: async (args) => {
        started.push("session");
        sessionArgs = args;
        await Promise.resolve();
        if (!started.includes("lease")) sessionFirst = true;
        return [];
      },
    },
    taskLease: { findMany: async (args) => (started.push("lease"), (leaseArgs = args), []) },
  };
  const { getTeamAgentPresence } = loadPresence(prisma);
  assert.deepEqual(await getTeamAgentPresence("team-1", { userId: 7 }, { teamVerified: true }), []);
  assert.equal(sessionFirst, false);
  assert.equal(sessionArgs.relationLoadStrategy, "join");
  assert.equal(leaseArgs.relationLoadStrategy, "join");
});

test("getTeamAgentPresence still checks team when not pre-verified", async () => {
  let teamLookups = 0;
  const prisma = {
    team: { findUnique: async () => ((teamLookups += 1), null) },
    project: { findMany: async () => [] },
    taskSession: { findMany: async () => [] },
    taskLease: { findMany: async () => [] },
  };
  const { getTeamAgentPresence, TeamAgentPresenceNotFoundError } = loadPresence(prisma);
  await assert.rejects(() => getTeamAgentPresence("missing"), (e) => e instanceof TeamAgentPresenceNotFoundError);
  assert.equal(teamLookups, 1);
});

test("personal AI usage route joins team and overlaps users with funding", async () => {
  const src = read("src/app/api/settings/ai-usage/personal/route.ts");
  assert.match(src, /relationLoadStrategy:\s*"join"/);
  assert.match(src, /Promise\.all\(\[[\s\S]*getTeamGatewayFunding/);
  let usersCalled = false;
  let fundingBeforeUsers = false;
  let teamArgs;
  const prisma = {
    team: { findUnique: async (a) => ((teamArgs = a), { googleAccount: { userId: 7 }, googleAccountId: "acc", members: [{ userId: 7 }] }) },
    user: { findMany: async () => ((usersCalled = true), [{ id: 7, displayName: "User", email: "u@example.com" }]) },
  };
  const route = loadModule("src/app/api/settings/ai-usage/personal/route.ts", {
    "next/server": { NextResponse: { json: Response.json } },
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 7, accountId: null }) },
    "@/app/api/ai/_lib/byokKeys": {
      getTeamGatewayFunding: async () => {
        await Promise.resolve();
        if (!usersCalled) fundingBeforeUsers = true;
        return { source: "shared", apiKey: null };
      },
    },
    "@/app/api/ai/_lib/planAllowancePolicy": { resolveTeamAllowancePolicy: async () => ({ mode: "legacy" }) },
    "@/app/api/ai/_lib/planGate": { storePlanIdForProject: async () => "Pro" },
    "@/lib/aiAllowancePolicy": { teamAiAllowanceUsd: () => 100 },
    "../gatewayUsage": { computePersonalTeamSharePct: async () => ({ usage: [] }) },
  });
  const res = await route.GET(new Request("https://example.test/api/settings/ai-usage/personal?teamId=team-1"));
  assert.equal(res.status, 200);
  assert.equal(teamArgs.relationLoadStrategy, "join");
  assert.equal(fundingBeforeUsers, false);
  assert.equal((await res.json()).fundingSource, "shared");
});
