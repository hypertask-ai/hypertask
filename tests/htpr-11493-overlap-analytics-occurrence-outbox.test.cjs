const assert = require("node:assert/strict");
const test = require("node:test");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");

const logRead = { where: { LoggedById: 6, log: "marker" }, select: { id: true } };
const outboxRead = { where: { key: "6:marker" }, select: { id: true } };

function harness(outboxEnabled = true) {
  const started = [];
  const delivered = [];
  const direct = [];
  const pending = {};
  const query = (name) => (args) => {
    started.push([name, args]);
    pending[name] = Promise.withResolvers();
    return pending[name].promise;
  };
  const tx = {
    $executeRaw: async () => 1,
    logs: { findFirst: query("logRead"), create: query("logWrite") },
    analyticsOutbox: { findUnique: query("outboxRead"), create: query("outboxWrite") },
  };
  const { captureAnalyticsOccurrence } = loadModule("src/lib/telemetry/analyticsOccurrences.ts", {
    "@prisma/client": { LogType: { Signup: "Signup" }, Status: { Normal: "Normal" }, Prisma: {} },
    "@/lib/prisma": { default: { user: { findUnique: async () => null }, $transaction: async (run) => run(tx) } },
    "./accountCategory": { accountCategory: () => "customer" },
    "./signupAnalytics": { postHogClient: () => ({ captureImmediate: async (row) => { direct.push(row); } }) },
    "./analyticsOutbox": {
      isAnalyticsOutboxEnabled: async () => outboxEnabled,
      deliverAnalyticsOutbox: async (row) => { delivered.push(row); },
    },
  });
  const computed = [];
  const capture = () => captureAnalyticsOccurrence(6, "saved_work", "marker", async (client) => {
    computed.push(client === tx);
    return { source: "server" };
  });
  return { started, delivered, direct, pending, computed, capture, names: () => started.map(([name]) => name) };
}

async function startWrites() {
  const h = harness();
  const done = h.capture();
  await nextTurn();
  h.pending.logRead.resolve(null);
  h.pending.outboxRead.resolve(null);
  await nextTurn();
  assert.deepEqual(h.computed, [true]);
  assert.deepEqual(h.names(), ["logRead", "outboxRead", "logWrite", "outboxWrite"]);
  return { ...h, done };
}

for (const [name, settle] of [
  ["an existing log", ({ logRead, outboxRead }) => { logRead.resolve({ id: 1 }); outboxRead.resolve(null); }],
  ["an existing outbox row", ({ logRead, outboxRead }) => { logRead.resolve(null); outboxRead.resolve({ id: "row" }); }],
  ["an existing log with a failed outbox read", ({ logRead, outboxRead }) => { outboxRead.reject(new Error("outbox read")); logRead.resolve({ id: 1 }); }],
]) {
  test(`outbox capture starts both narrow reads together and stops on ${name}`, async () => {
    const h = harness();
    const done = h.capture();
    await nextTurn();
    assert.deepEqual(h.started, [["logRead", logRead], ["outboxRead", outboxRead]]);
    settle(h.pending);
    await done;
    assert.deepEqual([h.started.length, h.computed, h.delivered, h.direct], [2, [], [], []]);
  });
}

test("outbox capture starts both writes together and delivers the created row", async () => {
  const { done, started, pending, delivered, direct } = await startWrites();
  assert.equal(started[2][1].data.log, "marker");
  assert.equal(started[3][1].data.key, "6:marker");
  assert.deepEqual(started[3][1].data.properties, { source: "server" });
  const row = { id: "created" };
  pending.outboxWrite.resolve(row);
  await nextTurn();
  assert.deepEqual(delivered, []);
  pending.logWrite.resolve({ id: 1 });
  await done;
  assert.deepEqual([delivered, direct], [[row], []]);
});

for (const logFails of [true, false]) {
  test(`outbox capture reports the ${logFails ? "log error first" : "outbox error when only it fails"}`, async () => {
    const { done, pending, delivered } = await startWrites();
    const rejected = assert.rejects(done, logFails ? /log write/ : /outbox write/);
    pending.outboxWrite.reject(new Error("outbox write"));
    await nextTurn();
    if (logFails) pending.logWrite.reject(new Error("log write"));
    else pending.logWrite.resolve({ id: 1 });
    await rejected;
    assert.deepEqual(delivered, []);
  });
}

test("direct capture reads only the log id and stops on an existing log", async () => {
  const h = harness(false);
  const done = h.capture();
  await nextTurn();
  assert.deepEqual(h.started, [["logRead", logRead]]);
  h.pending.logRead.resolve({ id: 1 });
  await done;
  assert.deepEqual([h.started.length, h.computed, h.direct], [1, [], []]);
});
