const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const syncSelect = {
  calendarId: true,
  cleanupPending: true,
  disconnectRequestedAt: true,
  encryptedRefreshToken: true,
  syncEnabled: true,
  userId: true,
};

const project = (row, select) =>
  Object.fromEntries(
    Object.entries(row).filter(([key]) => !select || select[key]),
  );

function harness({ row: overrides = {}, userExists = true, calendarExists = true } = {}) {
  let row = {
    calendarId: "calendar",
    calendarSummary: "Hypertask",
    cleanupPending: false,
    disconnectRequestedAt: null,
    encryptedAccessToken: "access",
    encryptedRefreshToken: "refresh",
    googleEmail: "owner@example.com",
    syncEnabled: true,
    syncError: null,
    userId: 6,
    ...overrides,
  };
  const reads = [];
  const updates = [];
  const listedCalendars = [];
  const revokedTokens = [];
  const { sweepGoogleCalendarConnections } = loadModule(
    "src/lib/googleCalendar/sync.ts",
    {
      "@/lib/crypto/byokCipher": { decryptSecret: (value) => value },
      "@/utils/controllers/projects/getAllIncludes": {
        getProjectWhere: () => ({}),
      },
      "@/lib/prisma": {
        default: {
          googleCalendarConnection: {
            findMany: async () => [{ userId: 6 }],
            findUnique: async ({ select }) => {
              reads.push(select);
              return row && project(row, select);
            },
            update: async ({ data, select }) => {
              updates.push({ data, select });
              Object.assign(row, data);
              return project(row, select);
            },
            updateMany: async ({ data }) => {
              Object.assign(row, data);
              return { count: 1 };
            },
            deleteMany: async () => {
              row = null;
              return { count: 1 };
            },
          },
          task: { findMany: async () => [] },
          user: { findUnique: async () => (userExists ? { id: 6 } : null) },
        },
      },
      "./client": {
        createGoogleCalendar: async () => ({
          id: "new-calendar",
          summary: "Hypertask",
        }),
        googleCalendarExists: async () => calendarExists,
        listGoogleCalendarEvents: async (calendarId) => {
          listedCalendars.push(calendarId);
          return [];
        },
        revokeGoogleToken: async (token) => {
          revokedTokens.push(token);
        },
        throwAfterGoogleCalendarCleanup: async (_calendarId, _token, error) => {
          throw error;
        },
      },
      "./connection": {
        getGoogleCalendarAccessTokenUnlocked: async () => "access",
        GoogleCalendarLockLostError: class extends Error {},
        withGoogleCalendarUserLock: async (_userId, action) =>
          action({ assertOwned() {} }),
      },
    },
  );
  return {
    listedCalendars,
    reads,
    revokedTokens,
    row: () => row,
    sweep: sweepGoogleCalendarConnections,
    updates,
  };
}

test("a normal sync reads only the connection fields it uses", async () => {
  const h = harness();
  assert.equal(await h.sweep(), 1);
  assert.deepEqual(h.reads, [{ disconnectRequestedAt: true }, syncSelect]);
  assert.deepEqual(h.updates, []);
  assert.deepEqual(h.listedCalendars, ["calendar"]);
  assert.ok(h.row().lastSyncedAt instanceof Date);
});

test("a replaced calendar syncs from the narrowed update result", async () => {
  const h = harness({ calendarExists: false });
  assert.equal(await h.sweep(), 1);
  assert.equal(h.updates.length, 1);
  assert.deepEqual(h.updates[0].select, syncSelect);
  assert.equal(h.updates[0].data.calendarId, "new-calendar");
  assert.deepEqual(h.listedCalendars, ["new-calendar"]);
  assert.ok(h.row().lastSyncedAt instanceof Date);
});

test("cleanup of a missing calendar returns only the connection key", async () => {
  const h = harness({
    calendarExists: false,
    row: { cleanupPending: true, syncEnabled: false },
  });
  assert.equal(await h.sweep(), 1);
  assert.equal(h.updates.length, 1);
  assert.deepEqual(h.updates[0].select, { userId: true });
  assert.equal(h.row().cleanupPending, false);
  assert.deepEqual(h.listedCalendars, []);
});

test("a deleted user still disconnects through the narrowed rows", async () => {
  const h = harness({ userExists: false });
  assert.equal(await h.sweep(), 1);
  assert.equal(h.updates.length, 1);
  assert.deepEqual(h.updates[0].select, { userId: true });
  assert.ok(h.updates[0].data.disconnectRequestedAt instanceof Date);
  assert.deepEqual(h.reads.slice(0, 2), [
    { disconnectRequestedAt: true },
    syncSelect,
  ]);
  assert.deepEqual(h.revokedTokens, ["refresh"]);
  assert.equal(h.row(), null);
});
