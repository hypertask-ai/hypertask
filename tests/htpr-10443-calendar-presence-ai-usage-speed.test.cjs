const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const read = (relativePath) =>
  fs.readFileSync(path.join(root, relativePath), "utf8");

function loadCalendarRoute({ calendarViews }) {
  let transactionCalls = 0;
  let accessibleCalls = 0;
  const prisma = {
    userSetting: {
      findUnique: async () => ({ calendarViews }),
      updateMany: async () => ({}),
    },
    $transaction: async (fn) => {
      transactionCalls += 1;
      return fn({
        userSetting: {
          findUnique: async () => ({ calendarViews }),
          updateMany: async () => ({}),
        },
        calendar_View: {
          createMany: async () => ({}),
        },
      });
    },
    calendar_View: {
      findMany: async () => [],
    },
  };
  const route = loadModule("src/app/api/calendar/views/route.ts", {
    "next/server": { NextResponse: { json: Response.json } },
    "@prisma/client": { Prisma: { DbNull: null, InputJsonValue: {} } },
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": {
      getSessionUser: async () => ({ userId: 7 }),
    },
    "@/models/Calendar/model": {
      isCalendarViewsPreference: (value) =>
        Boolean(value && Array.isArray(value.views)),
    },
    "@/models/Calendar/visibility": {
      isCalendarViewVisibleToViewer: () => true,
    },
    "./_lib": {
      calendarViewSelect: {},
      canAccessEveryCalendarProject: () => true,
      getAccessibleCalendarProjectIds: async () => {
        accessibleCalls += 1;
        return [1];
      },
      serializeCalendarView: (view) => view,
    },
    "./_schemas": { calendarViewFields: {} },
  });
  return {
    GET: route.GET,
    transactionCalls: () => transactionCalls,
    accessibleCalls: () => accessibleCalls,
  };
}

function loadPresence(prisma) {
  class RefusalError extends Error {
    constructor(options) {
      super(options.message);
      this.status = options.status;
      this.reason = options.reason;
      this.field = options.field;
    }
  }
  return loadModule("src/lib/mcp/agents/presence.ts", {
    "@/lib/api/refusal": { RefusalError },
    "@/lib/auth/agentScope": {
      agentScopeEnforced: () => false,
      recordAgentBoardScopeMiss: () => {},
    },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/projects/getAllIncludes": {
      projectContentAccessWhere: () => ({}),
    },
  });
}

test("calendar views GET skips the migration transaction when there are no legacy views", async () => {
  for (const calendarViews of [null, { views: [] }]) {
    const route = loadCalendarRoute({ calendarViews });
    const response = await route.GET({
      headers: new Headers(),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, views: [] });
    assert.equal(route.transactionCalls(), 0);
    assert.equal(route.accessibleCalls(), 1);
  }
});

test("calendar views GET opens the migration transaction when legacy views exist", async () => {
  const route = loadCalendarRoute({
    calendarViews: {
      views: [
        {
          id: "legacy-view-1",
          title: "Legacy",
          checkedProjects: [],
          taskFilters: {},
          settings: {},
          sort: null,
        },
      ],
    },
  });
  const response = await route.GET({ headers: new Headers() });
  assert.equal(response.status, 200);
  assert.equal(route.transactionCalls(), 1);
  assert.equal(route.accessibleCalls(), 1);
});

test("getTeamAgentPresence skips queries for empty projects and trusts verified teams", async () => {
  const calls = { team: 0, project: 0, session: 0, lease: 0 };
  const prisma = {
    team: {
      findUnique: async () => {
        calls.team += 1;
        return { id: "team-1", googleAccountId: "acc" };
      },
    },
    project: {
      findMany: async () => {
        calls.project += 1;
        return [];
      },
    },
    taskSession: {
      findMany: async () => {
        calls.session += 1;
        return [];
      },
    },
    taskLease: {
      findMany: async () => {
        calls.lease += 1;
        return [];
      },
    },
  };
  const { getTeamAgentPresence } = loadPresence(prisma);
  const agents = await getTeamAgentPresence(
    "team-1",
    { userId: 7 },
    { teamVerified: true },
  );
  assert.deepEqual(agents, []);
  assert.deepEqual(calls, { team: 0, project: 1, session: 0, lease: 0 });
});

test("getTeamAgentPresence runs session and lease reads in parallel with join loading", async () => {
  const started = [];
  let sessionResolvedBeforeLease = false;
  const sessionArgs = [];
  const leaseArgs = [];
  const prisma = {
    team: {
      findUnique: async () => {
        throw new Error("team lookup should be skipped");
      },
    },
    project: {
      findMany: async () => [{ id: 11 }],
    },
    taskSession: {
      findMany: async (args) => {
        started.push("session");
        sessionArgs.push(args);
        await Promise.resolve();
        if (!started.includes("lease")) sessionResolvedBeforeLease = true;
        return [];
      },
    },
    taskLease: {
      findMany: async (args) => {
        started.push("lease");
        leaseArgs.push(args);
        return [];
      },
    },
  };
  const { getTeamAgentPresence } = loadPresence(prisma);
  const agents = await getTeamAgentPresence(
    "team-1",
    { userId: 7 },
    { teamVerified: true },
  );
  assert.deepEqual(agents, []);
  assert.equal(sessionResolvedBeforeLease, false);
  assert.equal(sessionArgs[0].relationLoadStrategy, "join");
  assert.equal(leaseArgs[0].relationLoadStrategy, "join");
});

test("getTeamAgentPresence still checks the team when not pre-verified", async () => {
  let teamLookups = 0;
  const prisma = {
    team: {
      findUnique: async () => {
        teamLookups += 1;
        return null;
      },
    },
    project: { findMany: async () => [] },
    taskSession: { findMany: async () => [] },
    taskLease: { findMany: async () => [] },
  };
  const { getTeamAgentPresence, TeamAgentPresenceNotFoundError } =
    loadPresence(prisma);
  await assert.rejects(
    () => getTeamAgentPresence("missing-team"),
    (error) => error instanceof TeamAgentPresenceNotFoundError,
  );
  assert.equal(teamLookups, 1);
});

test("personal AI usage route relation-loads the team and overlaps users with funding", async () => {
  const routeSource = read(
    "src/app/api/settings/ai-usage/personal/route.ts",
  );
  assert.match(routeSource, /relationLoadStrategy:\s*"join"/);
  assert.match(
    routeSource,
    /Promise\.all\(\[[\s\S]*getTeamGatewayFunding/,
  );

  let usersCalled = false;
  let fundingCompletedBeforeUsers = false;
  let teamArgs;
  const prisma = {
    team: {
      findUnique: async (args) => {
        teamArgs = args;
        return {
          googleAccount: { userId: 7 },
          googleAccountId: "acc",
          members: [{ userId: 7 }],
        };
      },
    },
    user: {
      findMany: async () => {
        usersCalled = true;
        return [{ id: 7, displayName: "User", email: "u@example.com" }];
      },
    },
  };
  const route = loadModule(
    "src/app/api/settings/ai-usage/personal/route.ts",
    {
      "next/server": { NextResponse: { json: Response.json } },
      "@/lib/prisma": { default: prisma },
      "@/lib/auth/serverUser": {
        getServerCookieUser: async () => ({ id: 7, accountId: null }),
      },
      "@/app/api/ai/_lib/byokKeys": {
        getTeamGatewayFunding: async () => {
          await Promise.resolve();
          if (!usersCalled) fundingCompletedBeforeUsers = true;
          return { source: "shared", apiKey: null };
        },
      },
      "@/app/api/ai/_lib/planAllowancePolicy": {
        resolveTeamAllowancePolicy: async () => ({ mode: "legacy" }),
      },
      "@/app/api/ai/_lib/planGate": {
        storePlanIdForProject: async () => "Pro",
      },
      "@/lib/aiAllowancePolicy": {
        teamAiAllowanceUsd: () => 100,
      },
      "../gatewayUsage": {
        computePersonalTeamSharePct: async () => ({ usage: [] }),
      },
    },
  );
  const response = await route.GET(
    new Request(
      "https://example.test/api/settings/ai-usage/personal?teamId=team-1",
    ),
  );
  assert.equal(response.status, 200);
  assert.equal(teamArgs.relationLoadStrategy, "join");
  assert.equal(fundingCompletedBeforeUsers, false);
  assert.equal((await response.json()).fundingSource, "shared");
});
