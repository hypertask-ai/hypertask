const assert = require("node:assert/strict");
const test = require("node:test");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

const NOW_MS = Date.parse("2027-01-02T12:00:00.000Z");
const FRESH_EXPIRY = new Date("2099-01-01T00:00:00.000Z");
const READ_PAIR = ["connection.findUnique", "operation.findUnique"];
const WRITE_PAIR = ["connection.update", "operation.update"];

class FigmaOAuthRequestError extends Error {}

const expiredConnection = () => ({
  userId: 6,
  encryptedAccessToken: "old-access",
  encryptedRefreshToken: "old-refresh",
  expiresAt: new Date(0),
});

const issuedToken = () => ({
  accessToken: "access",
  refreshToken: "refresh",
  expiresAt: FRESH_EXPIRY,
  userId: "figma-user",
  figmaUserName: "Owner",
});

const rotatedToken = () => ({
  accessToken: "new-access",
  refreshToken: "new-refresh",
  expiresAt: FRESH_EXPIRY,
});

function setup({ connection = null, operation = null, beforeLock, refresh } = {}) {
  const state = { connection, operation, calls: [], overlaps: [] };
  let active = [];
  const model = (name) => {
    const tracked = (method, apply) => async (args) => {
      const call = `${name}.${method}`;
      state.calls.push(call);
      for (const other of active) state.overlaps.push([other, call].sort());
      active = [...active, call];
      await nextTurn();
      active = active.filter((other) => other !== call);
      return apply(args);
    };
    return {
      findUnique: tracked("findUnique", () => state[name]),
      upsert: tracked("upsert", ({ create, update }) => {
        state[name] = state[name] ? { ...state[name], ...update } : create;
        return state[name];
      }),
      update: tracked("update", ({ data }) => {
        state[name] = { ...state[name], ...data };
        return state[name];
      }),
      updateMany: tracked("updateMany", ({ where, data }) => {
        if (state[name]?.operationId !== where.operationId) return { count: 0 };
        state[name] = { ...state[name], ...data };
        return { count: 1 };
      }),
    };
  };
  const client = {
    figmaConnection: model("connection"),
    figmaConnectionOperation: model("operation"),
  };
  const figma = loadModule("src/lib/figma/connection.ts", {
    "@/lib/crypto/byokCipher": {
      decryptSecret: (value) => value,
      encryptSecret: (value) => value,
    },
    "@/lib/prisma": {
      default: {
        ...client,
        $transaction: async (action) =>
          action({ ...client, $executeRaw: async () => 1 }),
      },
    },
    "./oauth": {
      FigmaOAuthRequestError,
      getFigmaOAuthConfig: () => {
        beforeLock?.(state);
        return { clientId: "id", clientSecret: "secret" };
      },
      refreshFigmaToken: async () => {
        assert.ok(refresh, "unexpected token refresh");
        return refresh(state);
      },
    },
  });
  return { figma, state };
}

test("connecting overlaps the connection and operation writes", async () => {
  const { figma, state } = setup();
  const connected = await figma.connectFigmaUser(6, async () => issuedToken());

  assert.deepEqual(state.overlaps, [["connection.upsert", "operation.update"]]);
  assert.equal(connected, state.connection);
  assert.equal(connected.figmaUserId, "figma-user");
  assert.equal(state.connection.encryptedAccessToken, "access");
  assert.equal(state.operation.pendingUntil, null);
});

test("a superseded connect writes nothing and returns null", async () => {
  const { figma, state } = setup();
  const connected = await figma.connectFigmaUser(6, async () => {
    state.operation = { operationId: "newer", pendingUntil: null };
    return issuedToken();
  });

  assert.equal(connected, null);
  assert.equal(state.connection, null);
  assert.deepEqual(state.overlaps, []);
});

test("refreshing overlaps both locked read pairs and the token writes", async () => {
  const { figma, state } = setup({
    connection: expiredConnection(),
    refresh: rotatedToken,
  });

  assert.equal(await figma.getFigmaAccessToken(6, NOW_MS), "new-access");
  assert.deepEqual(state.overlaps, [READ_PAIR, READ_PAIR, WRITE_PAIR]);
  assert.equal(state.connection.encryptedAccessToken, "new-access");
  assert.equal(state.connection.encryptedRefreshToken, "new-refresh");
  assert.equal(state.operation.pendingUntil, null);
});

test("a connection removed before the lock returns null without a lease", async () => {
  const { figma, state } = setup({
    connection: expiredConnection(),
    beforeLock: (current) => {
      current.connection = null;
    },
  });

  assert.equal(await figma.getFigmaAccessToken(6, NOW_MS), null);
  assert.deepEqual(state.overlaps, [READ_PAIR]);
  assert.equal(state.operation, null);
});

test("a token refreshed before the lock wins over a pending operation", async () => {
  const pending = { operationId: "other", pendingUntil: FRESH_EXPIRY };
  const { figma, state } = setup({
    connection: expiredConnection(),
    operation: pending,
    beforeLock: (current) => {
      current.connection = {
        ...expiredConnection(),
        encryptedAccessToken: "already-fresh",
        expiresAt: FRESH_EXPIRY,
      };
    },
  });

  assert.equal(await figma.getFigmaAccessToken(6, NOW_MS), "already-fresh");
  assert.deepEqual(state.overlaps, [READ_PAIR]);
  assert.equal(state.operation, pending);
});

test("a pending operation blocks a second refresh until the deadline", async () => {
  const pending = { operationId: "other", pendingUntil: FRESH_EXPIRY };
  const { figma, state } = setup({
    connection: expiredConnection(),
    operation: pending,
  });

  await assert.rejects(
    figma.getFigmaAccessToken(6, NOW_MS, NOW_MS),
    /did not finish in time/,
  );
  assert.equal(state.operation, pending);
  assert.ok(!state.calls.includes("operation.upsert"));
});

test("a superseded refresh rejects even when a fresh replacement exists", async () => {
  const { figma, state } = setup({
    connection: expiredConnection(),
    refresh: (current) => {
      current.operation = { operationId: "newer", pendingUntil: null };
      current.connection = {
        ...expiredConnection(),
        encryptedAccessToken: "replacement-access",
        encryptedRefreshToken: "replacement-refresh",
        expiresAt: FRESH_EXPIRY,
      };
      return rotatedToken();
    },
  });

  await assert.rejects(
    figma.getFigmaAccessToken(6, NOW_MS),
    /connection changed during token refresh/,
  );
  assert.equal(state.connection.encryptedAccessToken, "replacement-access");
  assert.ok(!state.calls.includes("connection.update"));
});

test("a connection removed during refresh rejects without writing tokens", async () => {
  const { figma, state } = setup({
    connection: expiredConnection(),
    refresh: (current) => {
      current.connection = null;
      return rotatedToken();
    },
  });

  await assert.rejects(
    figma.getFigmaAccessToken(6, NOW_MS),
    /connection changed during token refresh/,
  );
  assert.equal(state.connection, null);
  assert.equal(state.operation.pendingUntil, null);
  assert.ok(!state.calls.includes("connection.update"));
});

test("a replaced connection returns its own fresh token", async () => {
  const { figma, state } = setup({
    connection: expiredConnection(),
    refresh: (current) => {
      current.connection = {
        ...expiredConnection(),
        encryptedAccessToken: "replacement-access",
        encryptedRefreshToken: "replacement-refresh",
        expiresAt: FRESH_EXPIRY,
      };
      return rotatedToken();
    },
  });

  assert.equal(await figma.getFigmaAccessToken(6, NOW_MS), "replacement-access");
  assert.ok(!state.calls.includes("connection.update"));
});
