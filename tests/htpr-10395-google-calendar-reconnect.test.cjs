const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

let row;
let accountGeneration = 0;
let managedEvents = [];
let deletedEvents = [];
let revokedTokens = [];
let onList = async () => {};

const sameValue = (left, right) =>
  left instanceof Date || right instanceof Date
    ? (left?.getTime?.() ?? left) === (right?.getTime?.() ?? right)
    : left === right;

function matchesWhere(where) {
  if (!row) return false;
  return Object.entries(where ?? {}).every(([key, value]) => {
    if (
      value &&
      typeof value === "object" &&
      !(value instanceof Date) &&
      "equals" in value
    ) {
      return sameValue(row[key], value.equals);
    }
    return sameValue(row[key], value);
  });
}

function applyData(data) {
  for (const [key, value] of Object.entries(data)) {
    row[key] =
      value && typeof value === "object" && "increment" in value
        ? (row[key] ?? 0) + value.increment
        : value;
  }
  row.updatedAt = new Date();
}

const googleCalendarConnection = {
  findUnique: async () => (row ? { ...row } : null),
  findMany: async ({ where }) => {
    if (!row) return [];
    const matches = where.OR.some((condition) => {
      if (condition.disconnectRequestedAt)
        return row.disconnectRequestedAt !== null;
      if (condition.cleanupPending !== undefined)
        return (
          row.cleanupPending === condition.cleanupPending &&
          row.syncError === condition.syncError
        );
      if (condition.syncEnabled !== undefined)
        return row.syncEnabled === condition.syncEnabled;
      return false;
    });
    return matches ? [{ userId: row.userId }] : [];
  },
  updateMany: async ({ where, data }) => {
    if (!matchesWhere(where)) return { count: 0 };
    applyData(data);
    return { count: 1 };
  },
  update: async ({ data }) => {
    applyData(data);
    return { ...row };
  },
  deleteMany: async ({ where }) => {
    if (!matchesWhere(where)) return { count: 0 };
    row = null;
    return { count: 1 };
  },
  create: async ({ data }) => {
    row = { ...data, updatedAt: new Date() };
    return row;
  },
};

const user = {
  findUnique: async () => ({ googleCalendarGeneration: accountGeneration }),
  update: async ({ data }) => {
    accountGeneration += data.googleCalendarGeneration.increment;
    return { googleCalendarGeneration: accountGeneration };
  },
};

const prisma = {
  $transaction: async (action) =>
    action({
      $queryRaw: async () => [{ googleCalendarGeneration: accountGeneration }],
      googleCalendarConnection,
      user,
    }),
  googleCalendarConnection,
  user,
  task: { findMany: async () => [] },
};

const stubs = {
  "@/lib/crypto/byokCipher": {
    decryptSecret: (value) =>
      value === "rotated" ? "rotated-refresh-token" : value,
    encryptSecret: (value) => value,
  },
  "@/lib/prisma": { default: prisma },
  "@/lib/redis": {
    getRedis: async () => ({
      eval: async () => 1,
      set: async () => "OK",
    }),
  },
  "@/lib/googleCalendar/oauth": {
    getGoogleCalendarOAuthConfig: () => ({}),
    GoogleOAuthRequestError: class extends Error {},
    refreshGoogleCalendarToken: async () => {
      throw new Error("unexpected refresh");
    },
  },
  "@/lib/googleCalendar/client": {
    createGoogleCalendar: async () => ({ id: "calendar", summary: "Hypertask" }),
    deleteGoogleCalendarEvent: async (_calendarId, _token, eventId) => {
      deletedEvents.push(eventId);
    },
    googleCalendarEventBody: () => ({}),
    googleCalendarEventId: (id) => `htask${id}`,
    googleCalendarTaskFingerprint: () => "fingerprint",
    googleCalendarExists: async () => true,
    insertGoogleCalendarEvent: async () => {},
    listGoogleCalendarEvents: async () => {
      await onList();
      return managedEvents;
    },
    revokeGoogleToken: async (token) => {
      revokedTokens.push(token);
    },
    throwAfterGoogleCalendarCleanup: async (_calendarId, _token, error) => {
      throw error;
    },
    updateGoogleCalendarEvent: async () => {},
  },
  "@/utils/controllers/projects/getAllIncludes": {
    getProjectWhere: () => ({}),
  },
};

const connection = loadModule("src/lib/googleCalendar/connection.ts", stubs);
const sync = loadModule("src/lib/googleCalendar/sync.ts", stubs);

const authorization = {
  accessToken: "new-access-token",
  email: "owner@example.com",
  expiresAt: new Date("2099-01-01T00:00:00.000Z"),
  refreshToken: "new-refresh-token",
  subject: "google-user",
};

function connectedRow() {
  return {
    userId: 6,
    calendarId: "calendar",
    calendarSummary: "Hypertask",
    cleanupPending: false,
    disconnectRequestedAt: null,
    encryptedAccessToken: "access-token",
    encryptedRefreshToken: "refresh-token",
    expiresAt: new Date("2099-01-01T00:00:00.000Z"),
    googleEmail: "owner@example.com",
    googleSubject: "google-user",
    lastSyncedAt: null,
    syncEnabled: true,
    syncError: null,
    updatedAt: new Date("2026-09-08T12:00:00.000Z"),
  };
}

test("reconnect during pending disconnect clears cleanup and enables sync", async () => {
  accountGeneration = 0;
  deletedEvents = [];
  revokedTokens = [];
  managedEvents = [];
  onList = async () => {};
  row = connectedRow();

  assert.equal(await connection.requestGoogleCalendarDisconnect(6), true);
  assert.equal(accountGeneration, 1);
  assert.equal(row.cleanupPending, true);
  assert.equal(row.disconnectRequestedAt instanceof Date, true);

  const result = await connection.connectGoogleCalendarUser(6, authorization, 1);
  assert.equal(result.syncEnabled, true);
  assert.equal(row.cleanupPending, false);
  assert.equal(row.disconnectRequestedAt, null);
  assert.equal(row.syncEnabled, true);
  assert.equal(row.syncError, null);
});

test("stale disconnect cleanup aborts after reconnect without wiping events", async () => {
  accountGeneration = 0;
  deletedEvents = [];
  revokedTokens = [];
  managedEvents = [{ id: "htask1" }];
  onList = async () => {};
  row = connectedRow();

  await connection.requestGoogleCalendarDisconnect(6);
  onList = async () => {
    onList = async () => {};
    await connection.connectGoogleCalendarUser(6, authorization, 1);
  };

  assert.equal(await sync.sweepGoogleCalendarConnections(), 0);
  assert.deepEqual(deletedEvents, []);
  assert.deepEqual(revokedTokens, []);
  assert.equal(row.cleanupPending, false);
  assert.equal(row.disconnectRequestedAt, null);
  assert.equal(row.syncEnabled, true);
  assert.equal(row.encryptedRefreshToken, "new-refresh-token");
});
