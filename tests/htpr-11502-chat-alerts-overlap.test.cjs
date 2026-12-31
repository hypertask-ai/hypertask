const assert = require("node:assert/strict");
const { test } = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const { evaluateAlerts } = loadModule("src/lib/ai/chatAlerts/store.ts");
const now = new Date("2026-12-31T12:00:00.000Z");
const windowAgo = new Date(now.getTime() - 15 * 60_000);
const kinds = ["error_rate", "latency"];
const breaching = { requestCount: 20, errorCount: 2, p95Ms: 20_001 };
const healthy = { requestCount: 20, errorCount: 0, p95Ms: 1000 };
const openIncidents = (healthySince) => kinds.map((kind) => ({ id: `${kind}-id`, kind, healthySince }));

function harness(metrics, incidents) {
  const events = [];
  const writes = [];
  const kindById = new Map(incidents.map(({ id, kind }) => [id, kind]));

  function classify(sql, values) {
    if (sql.includes("pg_advisory_xact_lock")) return { name: "lock" };
    if (sql.startsWith("SELECT clock_timestamp()")) return { name: "clock", rows: [{ now }] };
    if (sql.startsWith("WITH expiry_windows")) return { name: "expiry" };
    if (sql.startsWith('DELETE FROM "AiChatAlertSample"')) return { name: "sample-delete" };
    if (sql.startsWith('INSERT INTO "AiChatAlertSample"')) return { name: "sample-insert" };
    if (sql.startsWith("SELECT count(*)")) return { name: "metrics", rows: [metrics] };
    if (sql.startsWith('SELECT "id", "kind", "healthySince"')) return { name: "incidents", rows: incidents };
    if (sql.startsWith('DELETE FROM "AiChatAlertIncident"')) return { name: "retention" };
    if (sql.startsWith('INSERT INTO "AiChatAlertIncident"')) {
      const [id, , kind] = values;
      kindById.set(id, kind);
      return { name: `incident:${kind}`, write: { action: "open", kind } };
    }
    if (sql.startsWith('INSERT INTO "AiChatAlertDelivery"')) {
      const [id, incidentId, phase] = values;
      assert.equal(id, `${incidentId}:${phase}`);
      const kind = kindById.get(incidentId);
      return { name: `delivery:${kind}`, write: { action: phase, kind } };
    }
    assert.ok(sql.startsWith('UPDATE "AiChatAlertIncident"'), `Unexpected SQL: ${sql}`);
    const kind = kindById.get(values.at(-1));
    const action = sql.includes('"closedAt" =') ? "close" : sql.includes('"healthySince" = NULL') ? "reset" : "healthy";
    if (action !== "reset") assert.equal(values[0], now);
    return { name: `incident:${kind}`, write: { action, kind } };
  }

  async function run(strings, ...values) {
    const { name, rows = [], write } = classify(strings.join("?").trim(), values);
    events.push(`start ${name}`);
    if (write) writes.push(`${write.action}:${write.kind}`);
    await new Promise(setImmediate);
    events.push(`end ${name}`);
    return rows;
  }

  const db = { $transaction: (callback) => callback({ $queryRaw: run, $executeRaw: run }) };
  return { db, events, writes };
}

const position = (events, event) => {
  const index = events.indexOf(event);
  assert.notEqual(index, -1, `Missing event: ${event}`);
  return index;
};
const assertBefore = (events, first, second) =>
  assert.ok(position(events, first) < position(events, second), `${first} must precede ${second}`);
function assertOverlap(events, left, right) {
  assertBefore(events, `start ${left}`, `end ${right}`);
  assertBefore(events, `start ${right}`, `end ${left}`);
}

const cases = [
  { name: "opens breached incidents", metrics: breaching, incidents: [], actions: ["open", "breach"] },
  { name: "recovers after a full healthy window", metrics: healthy, incidents: openIncidents(windowAgo), actions: ["close", "recovery"] },
  { name: "starts the healthy timer", metrics: healthy, incidents: openIncidents(null), actions: ["healthy"] },
  { name: "resets the timer while breaching", metrics: breaching, incidents: openIncidents(windowAgo), actions: ["reset"] },
];

for (const { name, metrics, incidents, actions } of cases) {
  test(`${name} for both kinds concurrently`, async () => {
    const { db, events, writes } = harness(metrics, incidents);
    await evaluateAlerts(db, "production", { latencyMs: 1000, statusCode: 200 });

    const serial = ["lock", "clock", "expiry", "sample-delete", "sample-insert"];
    assert.deepEqual(events.slice(0, 10), serial.flatMap((step) => [`start ${step}`, `end ${step}`]));
    assertOverlap(events, "metrics", "incidents");
    assertOverlap(events, "incident:error_rate", "incident:latency");
    for (const kind of kinds) {
      assertBefore(events, "end metrics", `start incident:${kind}`);
      assertBefore(events, "end incidents", `start incident:${kind}`);
    }
    if (actions.length === 2) {
      assertOverlap(events, "delivery:error_rate", "delivery:latency");
      for (const kind of kinds) assertBefore(events, `end incident:${kind}`, `start delivery:${kind}`);
    }
    assert.deepEqual(events.slice(-2), ["start retention", "end retention"]);
    assert.deepEqual(writes.sort(), actions.flatMap((action) => kinds.map((kind) => `${action}:${kind}`)).sort());
  });
}
