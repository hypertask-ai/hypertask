const assert = require("node:assert/strict");
const test = require("node:test");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadRoute({ sessionUserId = null, ownerUserId = 6, transferAfterRead = false } = {}) {
  const calls = { reads: [], writes: [] };
  let currentOwnerUserId = ownerUserId;
  const prisma = {
    team: {
      findUnique: async (args) => {
        calls.reads.push(args);
        const team = { googleAccount: { userId: currentOwnerUserId } };
        if (transferAfterRead) currentOwnerUserId = 99;
        return team;
      },
      update: async (args) => {
        calls.writes.push(args);
        return {};
      },
      updateMany: async (args) => {
        const requestedOwnerId = args.where.googleAccount?.userId;
        if (args.where.id !== "team-1" || requestedOwnerId !== currentOwnerUserId) {
          return { count: 0 };
        }
        calls.writes.push(args);
        return { count: 1 };
      },
    },
  };
  const stubs = {
    "@/lib/auth/getSessionUser": {
      getSessionUser: async headers => headers.get("cookie") === "ht_session=valid-session" && sessionUserId !== null
        ? { userId: sessionUserId, source: "legacy" }
        : null,
    },
    "@/lib/prisma": { __esModule: true, default: prisma },
  };
  return { handler: callAppRoute(loadModule("src/app/api/teams/changeTeamName/route.ts", stubs)), calls };
}

function responseRecorder() {
  const result = { status: null, body: null };
  const response = {
    status(status) {
      result.status = status;
      return response;
    },
    json(body) {
      result.body = body;
      return response;
    },
  };
  return { response, result };
}

async function request(handler, { sessionToken = "valid-session", method = "POST", body } = {}) {
  const { response, result } = responseRecorder();
  await handler(
    {
      method,
      body: body ?? { teamId: "team-1", updatedTitle: " Renamed team " },
      cookies: sessionToken ? { ht_session: sessionToken } : {},
      headers: sessionToken ? { cookie: `ht_session=${sessionToken}` } : {},
    },
    response,
  );
  return result;
}

test("team rename rejects anonymous requests before reading or writing a team", async () => {
  const { handler, calls } = loadRoute();

  const result = await request(handler, { sessionToken: null });

  assert.equal(result.status, 401);
  assert.deepEqual(calls, { reads: [], writes: [] });
});

test("team rename rejects invalid sessions before reading or writing a team", async () => {
  const { handler, calls } = loadRoute();

  const result = await request(handler, { sessionToken: "forged-session" });

  assert.equal(result.status, 401);
  assert.deepEqual(calls, { reads: [], writes: [] });
});

test("team rename rejects an authenticated non-owner without writing", async () => {
  const { handler, calls } = loadRoute({ sessionUserId: 7, ownerUserId: 6 });

  const result = await request(handler);

  assert.equal(result.status, 403);
  assert.deepEqual(calls.writes, []);
});

test("team rename scopes the write to the authenticated owner", async () => {
  const { handler, calls } = loadRoute({ sessionUserId: 6, ownerUserId: 6 });

  const result = await request(handler);

  assert.equal(result.status, 200);
  assert.deepEqual(calls.writes, [
    {
      where: { id: "team-1", googleAccount: { userId: 6 } },
      data: { title: "Renamed team" },
    },
  ]);
});

test("team rename cannot write after ownership changes between check and update", async () => {
  const { handler, calls } = loadRoute({
    sessionUserId: 6,
    ownerUserId: 6,
    transferAfterRead: true,
  });

  const result = await request(handler);

  assert.equal(result.status, 403);
  assert.deepEqual(calls.writes, []);
});
