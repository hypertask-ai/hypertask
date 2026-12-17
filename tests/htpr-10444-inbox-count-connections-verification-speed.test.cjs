const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

test("connections list skips cookies on a current user and joins distinct client rows", async () => {
  let cookiesCalled = false;
  let findManyArgs;
  const row = {
    client_id: "client-1",
    client: { client_name: "Client One", createdAt: new Date("2026-01-01T00:00:00.000Z"), owner_id: 6, enabled: true },
    agent_id: "agent-1",
    agent: { displayName: "Agent One" },
    createdAt: new Date("2026-01-02T00:00:00.000Z"),
  };
  const GET = loadModule("src/app/api/connections/list/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "next/headers": { cookies: async () => { cookiesCalled = true; return { get: () => undefined }; } },
    "@/lib/auth/currentUser": { loadCurrentUser: async () => ({ user: { id: 6 } }) },
    "@/utils/edgeHelpers": { isValidUser: () => ({ isValid: false }) },
    "@/lib/prisma": { default: { oAuthAuthorizationCode: { findMany: async (args) => { findManyArgs = args; return [row]; } } } },
  }).GET;
  const response = await GET({ headers: new Headers() });
  assert.equal(cookiesCalled, false);
  assert.equal(findManyArgs.distinct.length, 1);
  assert.equal(findManyArgs.distinct[0], "client_id");
  assert.equal(findManyArgs.relationLoadStrategy, "join");
  assert.deepEqual(findManyArgs.where, { user_id: 6, used: true });
  assert.deepEqual(findManyArgs.orderBy, { createdAt: "desc" });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    success: true,
    connections: [{
      client_id: "client-1",
      client_name: "Client One",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      lastAuthorized: new Date("2026-01-02T00:00:00.000Z"),
      enabled: true,
      is_owner: true,
      connected_via_agent: true,
      agent_display_name: "Agent One",
    }],
  });
});

test("check-verification joins a narrow user select and returns verification state", async () => {
  let args;
  const GET = loadModule("src/app/api/users/check-verification/route.ts", {
    "next/server": { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    "@/lib/prisma": { default: { user: { findUnique: async (input) => { args = input; return { id: 6, email: "owner@example.com", UserSetting: { isVerified: false } }; } } } },
  }).GET;
  const response = await GET({ nextUrl: { searchParams: new URLSearchParams("userId=6") } });
  assert.equal(args.relationLoadStrategy, "join");
  assert.equal(args.include, undefined);
  assert.deepEqual(args.where, { id: 6 });
  assert.deepEqual(args.select, { id: true, email: true, UserSetting: { select: { isVerified: true } } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { success: true, isVerified: false, userId: 6 });
});
