const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const USER_ID = 6;
const CREATED_AT = new Date("2026-12-31T10:00:00.000Z");

function setup({ outboxEnabled, existingLog = null }) {
  const calls = { events: [], logCreates: [], delivered: [], captured: [] };
  const outboxRow = { id: "outbox-row" };
  const tx = {
    $executeRaw: async () => 1,
    logs: {
      findFirst: async () => existingLog,
      create: async (args) => {
        calls.events.push("log");
        calls.logCreates.push(args);
        return { id: 1 };
      },
    },
    analyticsOutbox: {
      findUnique: async () => null,
      create: async () => outboxRow,
    },
  };
  const { captureAnalyticsOccurrence } = loadModule("src/lib/telemetry/analyticsOccurrences.ts", {
    "@prisma/client": { LogType: { Signup: "Signup" }, Status: { Normal: "Normal" }, Prisma: {} },
    "@/lib/prisma": { default: { user: { findUnique: async () => null }, $transaction: async (run) => run(tx) } },
    "./accountCategory": { accountCategory: () => "customer" },
    "./signupAnalytics": {
      postHogClient: () => ({
        captureImmediate: async (row) => {
          calls.events.push("capture");
          calls.captured.push(row);
        },
      }),
    },
    "./analyticsOutbox": {
      isAnalyticsOutboxEnabled: async () => outboxEnabled,
      deliverAnalyticsOutbox: async (row) => { calls.delivered.push(row); },
    },
  });
  const capture = (options) => captureAnalyticsOccurrence(USER_ID, "saved_work", "marker", { source: "server" }, options);
  return { calls, capture, outboxRow };
}

for (const outboxEnabled of [true, false]) {
  const path = outboxEnabled ? "outbox" : "direct";

  for (const [name, options, extra] of [
    ["without a creation time", undefined, {}],
    ["with a creation time", { createdAt: CREATED_AT }, { createdAt: CREATED_AT }],
  ]) {
    test(`${path} capture ${name} writes the full log and returns only its id`, async () => {
      const { calls, capture } = setup({ outboxEnabled });
      await capture(options);
      assert.deepEqual(calls.logCreates, [{
        data: { log: "marker", LoggedById: USER_ID, type: "Signup", status: "Normal", ...extra },
        select: { id: true },
      }]);
    });
  }

  test(`${path} capture writes nothing when the log already exists`, async () => {
    const { calls, capture } = setup({ outboxEnabled, existingLog: { id: 1 } });
    await capture();
    assert.deepEqual(calls, { events: [], logCreates: [], delivered: [], captured: [] });
  });
}

test("outbox capture still delivers the full outbox row", async () => {
  const { calls, capture, outboxRow } = setup({ outboxEnabled: true });
  await capture();
  assert.equal(calls.delivered[0], outboxRow);
  assert.deepEqual([calls.delivered.length, calls.captured], [1, []]);
});

test("direct capture sends the event once before writing the log", async () => {
  const { calls, capture } = setup({ outboxEnabled: false });
  await capture();
  assert.deepEqual(calls.events, ["capture", "log"]);
  assert.equal(calls.captured[0].event, "saved_work");
  assert.deepEqual(calls.captured[0].properties, { source: "server" });
  assert.deepEqual(calls.delivered, []);
});
