const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { asPagesHandler } = require("./helpers/app-route-as-pages.cjs");

const stubs = {};
function stubModule(relativePath, exports) {
  stubs[`@/${relativePath.replace(/^src\//, "").replace(/\.ts$/, "")}`] = exports;
}

function loadTs(relativePath) {
  const loaded = loadModule(relativePath, stubs, { cache: new Map() });
  return typeof loaded === "function" ? loaded : loaded.default ?? loaded;
}

function makeRes() {
  const res = {
    setHeader() {},
    statusCode: null,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.payload = body;
      return this;
    },
  };
  return res;
}

function makeReq({ method = "GET", query = {}, body = {} } = {}) {
  return {
    method,
    query,
    body,
    headers: {},
  };
}

function makeNotificationStub(row) {
  const calls = { updateMany: [], update: [] };
  const notification = {
    findUnique: async () => row,
    updateMany: async (args) => {
      calls.updateMany.push(args);
      return { count: 1 };
    },
    update: async (args) => {
      calls.update.push(args);
      return { ...row, ...(args.data ?? {}) };
    },
  };
  return { notification, calls };
}

async function loadMarkAsDone({ row }) {
  const stub = makeNotificationStub(row);
  const broadcasts = [];
  stubModule("src/lib/flags.ts", {
    isFeatureEnabled: async () => false,
  });
  stubModule("src/lib/auth/getSessionUser.ts", {
    getSessionUser: async () => ({ userId: 6 }),
  });
  stubModule("src/lib/realtime/server.ts", {
    broadcastInboxChange: async (...args) => broadcasts.push(args),
    socketIdFromHeader: () => null,
  });
  stubModule("src/lib/prisma.ts", { default: { notification: stub.notification } });
  const handler = asPagesHandler(loadTs("src/app/api/notifications/markAsDone/route.ts"));
  return { handler, calls: stub.calls, broadcasts };
}


const archivedRow = { id: 5, userId: 6, taskId: 77, status: "Archive", type: "TaskReminder", archivedAt: new Date("2026-10-23T21:00:00.000Z") };

test("archiving a message that is already archived leaves it archived", async () => {
  const { handler, calls } = await loadMarkAsDone({ row: archivedRow });
  const res = makeRes();
  await handler(makeReq({ query: { id: "5", taskId: "77", intent: "archive" } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.status, "Archive");
  assert.deepEqual(calls.update, []);
  assert.deepEqual(calls.updateMany, []);
});

test("Undo, which sends no archive intent, still puts an archived message back", async () => {
  const { handler, calls } = await loadMarkAsDone({ row: archivedRow });
  const res = makeRes();
  await handler(makeReq({ query: { id: "5", taskId: "77" } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.status, "Normal");
  assert.equal(calls.update[0].data.status, "Normal");
});

test("archive intent still archives a message that is in the Inbox", async () => {
  const { handler, calls } = await loadMarkAsDone({ row: { ...archivedRow, status: "Normal", archivedAt: null } });
  const res = makeRes();
  await handler(makeReq({ query: { id: "5", taskId: "77", intent: "archive" } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.status, "Archive");
  assert.equal(calls.update[0].data.status, "Archive");
});
