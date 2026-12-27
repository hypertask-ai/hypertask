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
  return {
    setHeader() {},
    statusCode: null,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.payload = body; return this; },
  };
}

const inboxRow = { id: 5, userId: 6, taskId: 77, status: "Normal", type: "TaskReminder", archivedAt: null };

function loadHandler({ session = { userId: 6 } } = {}) {
  const updates = [];
  stubModule("src/lib/flags.ts", { isFeatureEnabled: async () => false });
  stubModule("src/lib/auth/getSessionUser.ts", { getSessionUser: async () => session });
  stubModule("src/lib/realtime/server.ts", { broadcastInboxChange: async () => {}, socketIdFromHeader: () => null });
  stubModule("src/lib/prisma.ts", { default: { notification: {
    findUnique: async () => inboxRow,
    updateMany: async () => ({ count: 1 }),
    update: async (args) => { updates.push(args); return { ...inboxRow, ...args.data }; },
  } } });
  return { handler: asPagesHandler(loadTs("src/app/api/notifications/markAsDone/route.ts")), updates };
}

const request = (method, extra) => ({ method, query: {}, body: undefined, headers: {}, ...extra });

test("a POST with a JSON body archives the message", async () => {
  const { handler, updates } = loadHandler();
  const res = makeRes();
  await handler(request("POST", { body: { id: 5, taskId: 77, userId: 6, type: "TaskReminder", intent: "archive" } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.status, "Archive");
  assert.equal(updates[0].where.id, 5);
});

test("a POST with a null task id still archives the message", async () => {
  const { handler, updates } = loadHandler();
  const res = makeRes();
  await handler(request("POST", { body: { id: 5, taskId: null, userId: 6, type: "TaskReminder" } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(updates[0].data.status, "Archive");
});

test("the old GET still archives while clients switch over", async () => {
  const { handler, updates } = loadHandler();
  const res = makeRes();
  await handler(request("GET", { query: { id: "5", taskId: "77", userId: "6", type: "TaskReminder" } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.status, "Archive");
  assert.equal(updates.length, 1);
});

test("a POST without a session is refused and archives nothing", async () => {
  const { handler, updates } = loadHandler({ session: null });
  const res = makeRes();
  await handler(request("POST", { body: { id: 5, taskId: 77 } }), res);
  assert.equal(res.statusCode, 401);
  assert.deepEqual(updates, []);
});

test("a POST for another user's message is refused", async () => {
  const { handler, updates } = loadHandler({ session: { userId: 99 } });
  const res = makeRes();
  await handler(request("POST", { body: { id: 5, taskId: 77 } }), res);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(updates, []);
});

test("other methods are still refused", async () => {
  const { handler } = loadHandler();
  const res = makeRes();
  await handler(request("PATCH"), res);
  assert.equal(res.statusCode, 405);
});
