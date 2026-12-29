const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");

const flush = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise((settle) => { resolve = settle; });
  return { promise, resolve };
}

function responseRecorder() {
  const result = { status: undefined, body: undefined, headers: {} };
  const response = {
    status(code) { result.status = code; return response; },
    json(body) { result.body = body; return response; },
    setHeader(name, value) { result.headers[name] = value; return response; },
  };
  return { response, result };
}

function startTeamRequest() {
  const access = deferred();
  const team = deferred();
  const started = [];
  const queries = [];
  const { GET } = loadModule("src/app/api/teams/getTeam/route.ts", {
    "@/lib/auth/desktopCliTokenUser": { logDesktopCliAuthorization: () => {} },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/teams/hasTeamMembershipAccess": {
      hasTeamMembershipAccess: (...args) => {
        started.push(["access", ...args]);
        return access.promise;
      },
    },
    "@/lib/prisma": {
      default: {
        team: {
          findUnique: (query) => {
            started.push(["team"]);
            queries.push(query);
            return team.promise;
          },
        },
      },
    },
  });
  const result = { status: undefined, body: undefined };
  const done = GET(new Request("https://example.invalid/api/teams/getTeam?teamId=team-1")).then(async (response) => {
    result.status = response.status;
    result.body = await response.json();
  });
  return { access, team, started, queries, result, done };
}

test("getTeam overlaps the access check with a joined team read", async () => {
  const run = startTeamRequest();
  await flush();
  assert.deepEqual(run.started, [["access", 7, "team-1"], ["team"]]);
  assert.equal(run.result.status, undefined);
  assert.deepEqual(run.queries, [{
    relationLoadStrategy: "join",
    where: { id: "team-1" },
    include: {
      googleAccount: true,
      subscriptionPlan: { where: { subscriptionStatus: { not: "Expired" } } },
    },
  }]);
  run.access.resolve(true);
  run.team.resolve({ id: "team-1" });
  await run.done;
  assert.equal(run.result.status, 200);
  assert.deepEqual(run.result.body, { id: "team-1" });
});

test("getTeam denies access without returning the resolved team", async () => {
  const run = startTeamRequest();
  run.team.resolve({ id: "team-1", title: "Private" });
  await flush();
  assert.equal(run.result.status, undefined);
  run.access.resolve(false);
  await run.done;
  assert.equal(run.result.status, 403);
  assert.deepEqual(run.result.body, { message: "Team access denied" });
});

test("getTeam returns 404 when an accessible team is missing", async () => {
  const run = startTeamRequest();
  run.access.resolve(true);
  run.team.resolve(null);
  await run.done;
  assert.equal(run.result.status, 404);
});

test("getByUserId joins the team relations", async () => {
  const queries = [];
  const handler = callAppRoute(loadModule("src/app/api/teams/getByUserId/route.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/db/softDeleteReads": { VISIBLE_ROW_STATUS: "Normal" },
    "@/lib/prisma": {
      default: { team: { findFirst: async (query) => { queries.push(query); return { id: "team-1" }; } } },
    },
  }));
  const { response, result } = responseRecorder();
  await handler({ method: "GET", headers: {} }, response);
  assert.equal(queries.length, 1);
  assert.equal(queries[0].relationLoadStrategy, "join");
  assert.equal(queries[0].where.googleAccount.userId, 7);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { id: "team-1" });
});

test("getHyper overlaps the session and HyperAI reads", async () => {
  const session = deferred();
  const hyper = deferred();
  const started = [];
  const { GET } = loadModule("src/app/api/users/getHyper/route.ts", {
    "@/lib/auth/getSessionUser": {
      getSessionUser: () => { started.push(["session"]); return session.promise; },
    },
    "@/utils/controllers/users/getHyper": {
      getHyperUser: (...args) => { started.push(["hyper", ...args]); return hyper.promise; },
    },
  });
  const done = GET(new Request("https://example.invalid/api/users/getHyper"));
  await flush();
  assert.deepEqual(started, [["session"], ["hyper", true]]);
  session.resolve({ userId: 7 });
  hyper.resolve({ id: 332 });
  const response = await done;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: 332 });
  assert.equal(response.headers.get("cache-control"), "private, max-age=300");
});

function loadAnnouncements({ user = async () => ({ id: 9 }), missing = async () => [], reads = [[]] } = {}) {
  const calls = [];
  const queries = [];
  const { getUserAnnouncements } = loadModule("src/utils/controllers/users/getAnnouncements.ts", {
    "@/lib/prisma": {
      default: {
        user: { findUnique: () => { calls.push("user"); return user(); } },
        announcments: { findMany: () => { calls.push("missing"); return missing(); } },
        userAnnouncement: {
          findMany: async (query) => {
            calls.push("read");
            queries.push(query);
            return reads[queries.length - 1];
          },
          createMany: async ({ data }) => {
            calls.push("create");
            assert.deepEqual(data, [{ userId: 9, announcementId: 3 }]);
            return { count: data.length };
          },
        },
      },
    },
  });
  return { getUserAnnouncements, calls, queries };
}

test("getUserAnnouncements reads stored rows once while checking for missing notes", async () => {
  const missing = deferred();
  const rows = [{ announcementId: 1, announcement: { body: {} } }];
  const { getUserAnnouncements, calls } = loadAnnouncements({ missing: () => missing.promise, reads: [rows] });
  const done = getUserAnnouncements(9);
  await flush();
  assert.deepEqual(calls.slice(1), ["missing", "read"]);
  missing.resolve([]);
  assert.deepEqual(await done, rows);
  assert.deepEqual(calls.slice(1), ["missing", "read"]);
});

test("getUserAnnouncements returns fresh rows after a backfill", async () => {
  const stored = { announcementId: 1, announcement: { body: {} } };
  const fresh = [{ announcementId: 3, announcement: { body: {} } }, stored];
  const { getUserAnnouncements, calls, queries } = loadAnnouncements({
    missing: async () => [{ id: 3, body: {} }],
    reads: [[stored], fresh],
  });
  assert.deepEqual(await getUserAnnouncements(9), fresh);
  assert.deepEqual(calls.slice(1), ["missing", "read", "create", "read"]);
  assert.deepEqual(queries[1], queries[0]);
});

test("getUserAnnouncements returns null for a missing user before reading announcements", async () => {
  const { getUserAnnouncements, calls } = loadAnnouncements({ user: async () => null });
  assert.equal(await getUserAnnouncements(9), null);
  assert.deepEqual(calls, ["user"]);
});
