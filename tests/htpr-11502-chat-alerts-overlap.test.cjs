const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const policy = loadModule("src/lib/ai/chatAlerts/policy.ts");
const NOW = new Date("2027-01-02T12:00:00.000Z");
const CUTOFF = new Date(NOW.getTime() - policy.AI_CHAT_ALERT_WINDOW_MS);
const HEALTHY_LONG_AGO = CUTOFF;
const BREACHING = { requestCount: 20, errorCount: 2, p95Ms: 20_001 };
const HEALTHY = { requestCount: 20, errorCount: 0, p95Ms: 1_000 };

const STATEMENTS = [
  ["lock", "pg_advisory_xact_lock"],
  ["clock", 'clock_timestamp() AS "now"'],
  ["resetExpired", "WITH expiry_windows"],
  ["pruneSamples", 'DELETE FROM "AiChatAlertSample"'],
  ["recordSample", 'INSERT INTO "AiChatAlertSample"'],
  ["metrics", "percentile_disc"],
  ["incidents", "FOR UPDATE"],
  ["openIncident", 'INSERT INTO "AiChatAlertIncident"'],
  ["closeIncident", 'SET "closedAt" ='],
  ["clearHealthy", 'SET "healthySince" = NULL WHERE "id"'],
  ["markHealthy", 'SET "healthySince" = '],
  ["enqueue", 'INSERT INTO "AiChatAlertDelivery"'],
  ["pruneIncidents", 'DELETE FROM "AiChatAlertIncident"'],
];
const SETUP = ["lock", "clock", "resetExpired", "pruneSamples", "recordSample"];

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function harness({ metrics = HEALTHY, incidents = [], gates = {} } = {}) {
  const calls = [];
  const results = { clock: [{ now: NOW }], metrics: [metrics], incidents };
  const run = async (strings, ...values) => {
    const text = strings.join("?");
    const name = STATEMENTS.find(([, marker]) => text.includes(marker))?.[0];
    assert.ok(name, `Unexpected statement: ${text}`);
    calls.push({ name, values });
    await gates[name]?.promise;
    return results[name] ?? 1;
  };
  let nextId = 0;
  const store = loadModule("src/lib/ai/chatAlerts/store.ts", {
    "node:crypto": { randomUUID: () => `incident-${++nextId}` },
  });
  const db = { $transaction: (callback) => callback({ $queryRaw: run, $executeRaw: run }) };
  return {
    evaluate: () => store.evaluateAlerts(db, "production", { latencyMs: 1_000, statusCode: 200 }),
    names: () => calls.map(({ name }) => name),
    valuesOf: (name) => calls.filter((call) => call.name === name).map(({ values }) => values),
  };
}

const openIncidents = (healthySince) => [
  { id: "errors", kind: "error_rate", healthySince },
  { id: "slow", kind: "latency", healthySince },
];

const deliveryValues = (id, phase, { requestCount, errorCount, p95Ms }) =>
  [`${id}:${phase}`, id, phase, requestCount, errorCount, p95Ms, NOW, NOW];

test("metrics and open incidents load together once the sample is recorded", async () => {
  const gates = { recordSample: deferred(), metrics: deferred(), incidents: deferred() };
  const { evaluate, names, valuesOf } = harness({ metrics: BREACHING, gates });

  const run = evaluate();
  await settle();
  assert.deepEqual(names(), SETUP);

  gates.recordSample.resolve();
  await settle();
  assert.deepEqual(names(), [...SETUP, "metrics", "incidents"]);

  gates.metrics.resolve();
  await settle();
  assert.equal(names().length, SETUP.length + 2);

  gates.incidents.resolve();
  await run;
  assert.deepEqual(valuesOf("metrics"), [["production", CUTOFF]]);
  assert.deepEqual(valuesOf("incidents"), [["production"]]);
  assert.equal(names().at(-1), "pruneIncidents");
});

test("simultaneous breaches open both incidents together and enqueue both breach deliveries", async () => {
  const gates = { openIncident: deferred(), enqueue: deferred() };
  const { evaluate, names, valuesOf } = harness({ metrics: BREACHING, gates });

  const run = evaluate();
  await settle();
  assert.deepEqual(valuesOf("openIncident"), [
    ["incident-1", "production", "error_rate", NOW],
    ["incident-2", "production", "latency", NOW],
  ]);
  assert.deepEqual(valuesOf("enqueue"), []);

  gates.openIncident.resolve();
  await settle();
  assert.deepEqual(valuesOf("enqueue"), [
    deliveryValues("incident-1", "breach", BREACHING),
    deliveryValues("incident-2", "breach", BREACHING),
  ]);
  assert.deepEqual(valuesOf("pruneIncidents"), []);

  gates.enqueue.resolve();
  await run;
  assert.equal(names().at(-1), "pruneIncidents");
});

test("simultaneous recoveries close both incidents together and enqueue both recovery deliveries", async () => {
  const gates = { closeIncident: deferred() };
  const { evaluate, valuesOf } = harness({ incidents: openIncidents(HEALTHY_LONG_AGO), gates });

  const run = evaluate();
  await settle();
  assert.deepEqual(valuesOf("closeIncident"), [[NOW, "errors"], [NOW, "slow"]]);
  assert.deepEqual(valuesOf("enqueue"), []);

  gates.closeIncident.resolve();
  await run;
  assert.deepEqual(valuesOf("enqueue"), [
    deliveryValues("errors", "recovery", HEALTHY),
    deliveryValues("slow", "recovery", HEALTHY),
  ]);
});

for (const { label, metrics, healthySince, update, expected } of [
  { label: "ongoing breaches clear the healthy timer", metrics: BREACHING, healthySince: NOW, update: "clearHealthy", expected: [["errors"], ["slow"]] },
  { label: "newly healthy incidents start the healthy timer", metrics: HEALTHY, healthySince: null, update: "markHealthy", expected: [[NOW, "errors"], [NOW, "slow"]] },
]) {
  test(`${label} without a delivery`, async () => {
    const { evaluate, names, valuesOf } = harness({ metrics, incidents: openIncidents(healthySince) });
    await evaluate();
    assert.deepEqual(valuesOf(update), expected);
    assert.deepEqual(names(), [...SETUP, "metrics", "incidents", update, update, "pruneIncidents"]);
  });
}

test("one kind can breach while the other stays healthy", async () => {
  const metrics = { ...HEALTHY, errorCount: 2 };
  const { evaluate, names, valuesOf } = harness({ metrics, incidents: [openIncidents(NOW)[1]] });
  await evaluate();
  assert.deepEqual(valuesOf("openIncident"), [["incident-1", "production", "error_rate", NOW]]);
  assert.deepEqual(valuesOf("enqueue"), [deliveryValues("incident-1", "breach", metrics)]);
  assert.deepEqual(names(), [...SETUP, "metrics", "incidents", "openIncident", "enqueue", "pruneIncidents"]);
});
