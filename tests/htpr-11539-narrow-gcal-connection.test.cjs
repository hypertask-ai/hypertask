const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const CONNECT_SELECT = {
  calendarId: true,
  calendarSummary: true,
  encryptedRefreshToken: true,
  googleSubject: true,
  updatedAt: true,
};

const authorization = {
  accessToken: "new-access-token",
  email: "owner@example.com",
  expiresAt: new Date("2099-01-01T00:00:00.000Z"),
  refreshToken: "new-refresh-token",
  subject: "google-user",
};

function storedConnection() {
  return {
    userId: 6,
    calendarId: "calendar",
    calendarSummary: "Saved calendar",
    encryptedAccessToken: "old-access-token",
    encryptedRefreshToken: "saved-refresh-token",
    googleEmail: "owner@example.com",
    googleSubject: "google-user",
    updatedAt: new Date("2026-09-08T12:00:00.000Z"),
  };
}

function project(record, select) {
  if (!record || !select) return record;
  return Object.fromEntries(
    Object.keys(select).map((key) => {
      assert.ok(key in record, `unknown selected column ${key}`);
      return [key, record[key]];
    }),
  );
}

function setup(initialRow) {
  const calls = { create: [], findUnique: [], updateMany: [], userUpdate: [] };
  const state = { generation: 0, row: initialRow };
  const googleCalendarConnection = {
    create: async (args) => {
      calls.create.push(args);
      state.row = { ...args.data };
      return project(state.row, args.select);
    },
    findUnique: async (args) => {
      calls.findUnique.push(args);
      return project(state.row, args.select);
    },
    updateMany: async (args) => {
      calls.updateMany.push(args);
      if (!state.row) return { count: 0 };
      Object.assign(state.row, args.data);
      return { count: 1 };
    },
  };
  const user = {
    update: async (args) => {
      calls.userUpdate.push(args);
      state.generation += args.data.googleCalendarGeneration.increment;
      return project({ id: args.where.id }, args.select);
    },
  };
  const prisma = {
    $transaction: async (action) =>
      action({
        $queryRaw: async () => [{ googleCalendarGeneration: state.generation }],
        googleCalendarConnection,
        user,
      }),
    googleCalendarConnection,
    user,
  };
  const connection = loadModule("src/lib/googleCalendar/connection.ts", {
    "@/lib/crypto/byokCipher": {
      decryptSecret: (value) => value,
      encryptSecret: (value) => value,
    },
    "@/lib/prisma": { default: prisma },
    "@/lib/redis": {
      getRedis: async () => ({ eval: async () => 1, set: async () => "OK" }),
    },
    "./client": {
      createGoogleCalendar: async () => ({
        id: "new-calendar",
        summary: "Hypertask",
      }),
      googleCalendarExists: async () => true,
      throwAfterGoogleCalendarCleanup: async (_calendarId, _token, error) => {
        throw error;
      },
    },
    "./oauth": {
      getGoogleCalendarOAuthConfig: () => ({}),
      GoogleOAuthRequestError: class extends Error {},
      refreshGoogleCalendarToken: async () => {
        throw new Error("unexpected refresh");
      },
    },
  });
  return { calls, connection, state };
}

test("a first connection reads and returns only the columns it needs", async () => {
  const { calls, connection, state } = setup(null);

  const result = await connection.connectGoogleCalendarUser(6, authorization, 0);

  assert.deepEqual(calls.findUnique, [
    { where: { userId: 6 }, select: CONNECT_SELECT },
  ]);
  assert.equal(calls.create.length, 1);
  assert.deepEqual(calls.create[0].select, { userId: true });
  assert.equal(state.row.userId, 6);
  assert.equal(state.row.encryptedRefreshToken, "new-refresh-token");
  assert.deepEqual(result, {
    calendarSummary: "Hypertask",
    googleEmail: "owner@example.com",
    syncEnabled: true,
  });
});

test("a reconnect works from the narrowed row alone", async () => {
  const { calls, connection, state } = setup(storedConnection());

  const result = await connection.connectGoogleCalendarUser(
    6,
    { ...authorization, refreshToken: undefined },
    0,
  );

  assert.deepEqual(calls.findUnique[0].select, CONNECT_SELECT);
  assert.equal(calls.create.length, 0);
  assert.deepEqual(calls.updateMany[0].where, {
    userId: 6,
    googleSubject: "google-user",
    updatedAt: new Date("2026-09-08T12:00:00.000Z"),
  });
  assert.equal(state.row.calendarId, "calendar");
  assert.equal(state.row.encryptedRefreshToken, "saved-refresh-token");
  assert.equal(result.calendarSummary, "Saved calendar");
});

test("a disconnect returns only the user id from the generation bump", async () => {
  const { calls, connection, state } = setup(storedConnection());

  assert.equal(await connection.requestGoogleCalendarDisconnect(6), true);

  assert.deepEqual(calls.userUpdate, [
    {
      where: { id: 6 },
      data: { googleCalendarGeneration: { increment: 1 } },
      select: { id: true },
    },
  ]);
  assert.equal(state.generation, 1);
  assert.equal(state.row.cleanupPending, true);
  assert.equal(state.row.syncEnabled, false);
});
