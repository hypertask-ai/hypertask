const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ONLY = { userId: true };
const NOW_MS = Date.parse("2026-12-31T12:00:00.000Z");
const FRESH_EXPIRY = new Date("2099-01-01T00:00:00.000Z");

class FigmaOAuthRequestError extends Error {
  constructor(oauthError) {
    super("Figma OAuth request failed");
    this.oauthError = oauthError;
  }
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

function createStore(initialRow) {
  const store = { row: initialRow, upserts: [], updates: [] };
  store.client = {
    findUnique: async ({ select }) => project(store.row, select),
    upsert: async (args) => {
      store.upserts.push(args);
      store.row = store.row
        ? { ...store.row, ...args.update }
        : { ...args.create, updatedAt: new Date(NOW_MS) };
      return project(store.row, args.select);
    },
    update: async (args) => {
      store.updates.push(args);
      assert.ok(store.row, "update requires an existing row");
      store.row = { ...store.row, ...args.data };
      return project(store.row, args.select);
    },
    updateMany: async ({ where, data }) => {
      if (store.row?.operationId !== where.operationId) return { count: 0 };
      store.row = { ...store.row, ...data };
      return { count: 1 };
    },
    deleteMany: async () => {
      const count = store.row ? 1 : 0;
      store.row = null;
      return { count };
    },
  };
  return store;
}

function expiredConnection() {
  return {
    userId: 6,
    encryptedAccessToken: "old-access",
    encryptedRefreshToken: "old-refresh",
    expiresAt: new Date(0),
    figmaUserId: "figma-user",
    figmaUserName: "Owner",
    updatedAt: new Date(0),
  };
}

function setup({ row = null, refreshFigmaToken } = {}) {
  const connections = createStore(row);
  const operations = createStore(null);
  const client = {
    figmaConnection: connections.client,
    figmaConnectionOperation: operations.client,
  };
  const prisma = {
    ...client,
    $transaction: async (action) =>
      action({ ...client, $executeRaw: async () => 1 }),
  };
  const connection = loadModule("src/lib/figma/connection.ts", {
    "@/lib/crypto/byokCipher": {
      decryptSecret: (value) => value,
      encryptSecret: (value) => value,
    },
    "@/lib/prisma": { default: prisma },
    "./oauth": {
      FigmaOAuthRequestError,
      getFigmaOAuthConfig: () => ({ clientId: "id", clientSecret: "secret" }),
      refreshFigmaToken,
    },
  });
  return { connection, connections, operations };
}

function assertNarrowOperationWrites(operations, { upserts, updates }) {
  assert.deepEqual(
    operations.upserts.map(({ select }) => select),
    Array(upserts).fill(USER_ONLY),
  );
  assert.deepEqual(
    operations.updates.map(({ select }) => select),
    Array(updates).fill(USER_ONLY),
  );
  assert.equal(operations.row.pendingUntil, null);
}

test("connecting narrows operation writes and keeps the returned profile", async () => {
  const { connection, connections, operations } = setup();
  const connected = await connection.connectFigmaUser(6, async () => ({
    accessToken: "access",
    refreshToken: "refresh",
    expiresAt: FRESH_EXPIRY,
    userId: "figma-user",
    figmaUserName: "Owner",
  }));

  assert.deepEqual(connected, {
    figmaUserId: "figma-user",
    figmaUserName: "Owner",
    updatedAt: new Date(NOW_MS),
  });
  assert.equal(connections.row.encryptedAccessToken, "access");
  assertNarrowOperationWrites(operations, { upserts: 1, updates: 1 });
});

test("disconnecting narrows the operation write and removes the connection", async () => {
  const { connection, connections, operations } = setup({
    row: expiredConnection(),
  });
  await connection.disconnectFigmaUser(6);

  assert.equal(connections.row, null);
  assertNarrowOperationWrites(operations, { upserts: 1, updates: 0 });
});

test("refreshing narrows token and operation writes and stores the rotated token", async () => {
  const { connection, connections, operations } = setup({
    row: expiredConnection(),
    refreshFigmaToken: async () => ({
      accessToken: "new-access",
      refreshToken: "new-refresh",
      expiresAt: FRESH_EXPIRY,
    }),
  });

  assert.equal(await connection.getFigmaAccessToken(6, NOW_MS), "new-access");
  assert.deepEqual(
    connections.updates.map(({ select }) => select),
    [USER_ONLY],
  );
  assert.equal(connections.row.encryptedAccessToken, "new-access");
  assert.equal(connections.row.encryptedRefreshToken, "new-refresh");
  assert.deepEqual(connections.row.expiresAt, FRESH_EXPIRY);
  assertNarrowOperationWrites(operations, { upserts: 1, updates: 1 });
});

test("a rejected refresh grant narrows operation writes and removes the connection", async () => {
  const { connection, connections, operations } = setup({
    row: expiredConnection(),
    refreshFigmaToken: async () => {
      throw new FigmaOAuthRequestError("invalid_grant");
    },
  });

  assert.equal(await connection.getFigmaAccessToken(6, NOW_MS), null);
  assert.equal(connections.row, null);
  assertNarrowOperationWrites(operations, { upserts: 1, updates: 1 });
});
