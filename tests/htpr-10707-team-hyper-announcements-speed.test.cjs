const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const WEEK_FLAG = "htpr-9064-latest-updates-week";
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
  const { default: handler } = loadModule("src/pages/api/teams/getTeam.ts", {
    "@/lib/auth/desktopCliTokenUser": { logDesktopCliResponse: () => {} },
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
  const { response, result } = responseRecorder();
  const done = handler({ method: "GET", headers: {}, query: { teamId: "team-1" } }, response);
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
  const { default: handler } = loadModule("src/pages/api/teams/getByUserId.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/db/softDeleteReads": { VISIBLE_ROW_STATUS: "Normal" },
    "@/lib/prisma": {
      default: { team: { findFirst: async (query) => { queries.push(query); return { id: "team-1" }; } } },
    },
  });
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
  const { default: handler } = loadModule("src/pages/api/users/getHyper.ts", {
    "@/lib/auth/getSessionUser": {
      getSessionUser: () => { started.push(["session"]); return session.promise; },
    },
    "@/utils/controllers/users/getHyper": {
      getHyperUser: (...args) => { started.push(["hyper", ...args]); return hyper.promise; },
    },
  });
  const { response, result } = responseRecorder();
  const done = handler({ method: "GET", headers: {} }, response);
  await flush();
  assert.deepEqual(started, [["session"], ["hyper", true]]);
  session.resolve({ userId: 7 });
  hyper.resolve({ id: 332 });
  await done;
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { id: 332 });
  assert.equal(result.headers["Cache-Control"], "private, max-age=300");
});

function loadAnnouncements({ flag = false, user = async () => ({ id: 9 }), missing = async () => [], reads = [[]] } = {}) {
  const calls = [];
  const queries = [];
  const { getUserAnnouncements } = loadModule("src/utils/controllers/users/getAnnouncements.ts", {
    "@/lib/flags": stubFlags({
      [WEEK_FLAG]: () => {
        calls.push("flag");
        return typeof flag === "function" ? flag() : flag;
      },
    }),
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

test("getUserAnnouncements overlaps the flag and user reads", async () => {
  const flag = deferred();
  const user = deferred();
  const { getUserAnnouncements, calls } = loadAnnouncements({ flag: () => flag.promise, user: () => user.promise });
  const done = getUserAnnouncements(9);
  await flush();
  assert.deepEqual([...calls].sort(), ["flag", "user"]);
  flag.resolve(false);
  user.resolve({ id: 9 });
  assert.deepEqual(await done, []);
});

test("getUserAnnouncements reads stored rows once while checking for missing notes", async () => {
  const missing = deferred();
  const rows = [{ announcementId: 1 }];
  const { getUserAnnouncements, calls } = loadAnnouncements({ missing: () => missing.promise, reads: [rows] });
  const done = getUserAnnouncements(9);
  await flush();
  assert.deepEqual(calls.slice(2), ["missing", "read"]);
  missing.resolve([]);
  assert.equal(await done, rows);
  assert.deepEqual(calls.slice(2), ["missing", "read"]);
});

test("getUserAnnouncements returns fresh rows after a backfill", async () => {
  const fresh = [{ announcementId: 3 }, { announcementId: 1 }];
  const { getUserAnnouncements, calls, queries } = loadAnnouncements({
    missing: async () => [{ id: 3 }],
    reads: [[{ announcementId: 1 }], fresh],
  });
  assert.equal(await getUserAnnouncements(9), fresh);
  assert.deepEqual(calls.slice(2), ["missing", "read", "create", "read"]);
  assert.deepEqual(queries[1], queries[0]);
});

test("getUserAnnouncements returns null for a missing user before reading announcements", async () => {
  const { getUserAnnouncements, calls } = loadAnnouncements({ user: async () => null });
  assert.equal(await getUserAnnouncements(9), null);
  assert.deepEqual([...calls].sort(), ["flag", "user"]);
});

test("getUserAnnouncements keeps the fifteen-note limit when the flag read fails", async () => {
  const { getUserAnnouncements, queries } = loadAnnouncements({
    flag: () => { throw new Error("flags unavailable"); },
  });
  assert.deepEqual(await getUserAnnouncements(9), []);
  assert.equal(queries[0].take, 15);
  assert.deepEqual(queries[0].where, { userId: 9 });
});
