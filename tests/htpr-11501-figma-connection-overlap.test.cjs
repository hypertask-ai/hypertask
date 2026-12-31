const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { createJiti } = require("jiti");
const { stubModule } = require("./helpers/loadModule.cjs");

process.env.BYOK_CIPHER_SECRET = "figma-overlap-test-secret";
process.env.FIGMA_CLIENT_ID = "figma-client";
process.env.FIGMA_CLIENT_SECRET = "figma-secret";

const root = path.resolve(__dirname, "..");
const HOUR_MS = 60 * 60 * 1000;
const READ_PAIR = "connection.findUnique+operation.findUnique";
let row, operation, inFlight, maxInFlight, overlaps, writes, onLock;

async function track(label, action) {
  for (const other of inFlight) overlaps.push([other, label].sort().join("+"));
  inFlight.push(label);
  maxInFlight = Math.max(maxInFlight, inFlight.length);
  if (!label.endsWith("findUnique")) writes.push(label);
  await new Promise((resolve) => setTimeout(resolve, 5));
  inFlight = inFlight.filter((other) => other !== label);
  return action();
}

const stores = {
  figmaConnection: {
    findUnique: () => track("connection.findUnique", () => row),
    upsert: ({ update }) => track("connection.upsert", () => (row = { ...row, ...update })),
    update: ({ data }) => track("connection.update", () => (row = { ...row, ...data })),
  },
  figmaConnectionOperation: {
    findUnique: () => track("operation.findUnique", () => operation),
    upsert: ({ update }) => track("operation.upsert", () => (operation = { ...update })),
    update: ({ data }) => track("operation.update", () => (operation = { ...operation, ...data })),
    updateMany: ({ where, data }) =>
      track("operation.updateMany", () => {
        if (operation.operationId === where.operationId) operation = { ...operation, ...data };
      }),
  },
};
const prisma = {
  ...stores,
  $transaction: (action) => action({ ...stores, $executeRaw: async () => onLock?.() }),
};
stubModule({ after() {} }, "src/lib/prisma.ts", { __esModule: true, default: prisma });
const jiti = createJiti(__filename, { interopDefault: true, alias: { "@": path.join(root, "src") } });
const { connectFigmaUser, getFigmaAccessToken } = jiti(path.join(root, "src/lib/figma/connection.ts"));

const originalFetch = global.fetch;
const token = (expiresAt) => ({
  accessToken: "old-access",
  refreshToken: "old-refresh",
  expiresAt,
  userId: "figma-user",
  figmaUserName: null,
});
const resetTracking = () => {
  inFlight = [];
  maxInFlight = 0;
  overlaps = [];
  writes = [];
};

test.beforeEach(async () => {
  row = operation = onLock = null;
  resetTracking();
  await connectFigmaUser(6, async () => token(new Date(0)));
  resetTracking();
  global.fetch = async () => Response.json({ access_token: "new-access", expires_in: 3600 });
});
test.after(() => {
  global.fetch = originalFetch;
});

test("connect saves the connection and clears its lease together", async () => {
  const connected = await connectFigmaUser(6, async () => token(new Date(Date.now() + HOUR_MS)));
  assert.equal(connected.figmaUserId, "figma-user");
  assert.equal(operation.pendingUntil, null);
  assert.deepEqual(overlaps, ["connection.upsert+operation.update"]);
  assert.equal(maxInFlight, 2);
});

test("refresh overlaps lock reads, persist reads and persist writes", async () => {
  assert.equal(await getFigmaAccessToken(6), "new-access");
  assert.equal(operation.pendingUntil, null);
  assert.deepEqual(overlaps, [READ_PAIR, READ_PAIR, "connection.update+operation.update"]);
  assert.equal(maxInFlight, 2);
});

test("superseded operations never write a connection", async () => {
  const supersede = () => (operation = { operationId: "newer", pendingUntil: null });
  const connected = await connectFigmaUser(6, async () => (supersede(), token(new Date())));
  assert.equal(connected, null);
  global.fetch = async () => (supersede(), Response.json({ access_token: "new-access", expires_in: 3600 }));
  await assert.rejects(getFigmaAccessToken(6), /changed during token refresh/);
  assert.equal(operation.operationId, "newer");
  assert.equal(writes.some((label) => label.startsWith("connection.")), false);
});

test("a token already refreshed under the lock is returned without writes", async () => {
  onLock = () => (row = { ...row, expiresAt: new Date(Date.now() + HOUR_MS) });
  global.fetch = () => assert.fail("must not refresh");
  assert.equal(await getFigmaAccessToken(6), "old-access");
  assert.deepEqual(overlaps, [READ_PAIR]);
  assert.deepEqual(writes, []);
});
