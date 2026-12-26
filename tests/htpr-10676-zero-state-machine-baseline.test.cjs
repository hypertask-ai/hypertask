const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const TASK_ID = 42;
const LOCK_KEY = `ai-summary:view-refresh:${TASK_ID}`;

function memoryRedis() {
  const values = new Map([[`ai-summary:stale:${TASK_ID}`, "1"]]);
  return {
    values,
    get: async (key) => values.get(key) ?? null,
    set: async (key, value, ...options) => {
      if (options.includes("NX") && values.has(key)) return null;
      values.set(key, value);
      return "OK";
    },
    del: async (key) => (values.delete(key) ? 1 : 0),
    eval: async (script, keyCount, key, token) => {
      assert.equal(keyCount, 1);
      assert.match(script, /get.*KEYS\[1\].*==\s*ARGV\[1\].*del.*KEYS\[1\]/s);
      if (values.get(key) !== token) return 0;
      values.delete(key);
      return 1;
    },
  };
}

function loadFreshness(redis, scheduleJobById) {
  return loadModule("src/app/api/ai/_lib/taskSummaryFreshness.ts", {
    "@/lib/redis": { getRedis: async () => redis },
    "@/lib/qstash": { scheduleJobById },
  });
}

const unsuccessfulSchedules = [
  ["is dropped", "coalesced", async () => null],
  ["throws", "unavailable", async () => { throw new Error("queue down"); }],
];

for (const [outcome, decision, finish] of unsuccessfulSchedules) {
  test(`a slow summary refresh whose schedule ${outcome} keeps the newer caller's lock`, async (t) => {
    t.mock.method(console, "error", () => {});
    const redis = memoryRedis();
    const args = { taskId: TASK_ID, ownerUserId: 6 };
    let calls = 0;
    let slowToken;
    let newerToken;
    const freshness = loadFreshness(redis, async () => {
      calls += 1;
      if (calls === 2) return { messageId: "newer" };
      slowToken = redis.values.get(LOCK_KEY);
      redis.values.delete(LOCK_KEY);
      assert.equal(await freshness.requestTaskSummaryRefreshOnView(args), "scheduled");
      newerToken = redis.values.get(LOCK_KEY);
      return finish();
    });

    assert.equal(await freshness.requestTaskSummaryRefreshOnView(args), decision);
    assert.ok(newerToken);
    assert.equal(redis.values.get(LOCK_KEY), newerToken);
    assert.notEqual(slowToken, newerToken);
  });

  test(`a summary refresh whose schedule ${outcome} releases its own lock`, async (t) => {
    t.mock.method(console, "error", () => {});
    const redis = memoryRedis();
    const freshness = loadFreshness(redis, finish);
    assert.equal(await freshness.requestTaskSummaryRefreshOnView({ taskId: TASK_ID, ownerUserId: 6 }), decision);
    assert.equal(redis.values.has(LOCK_KEY), false);
  });
}

test("a removal ticket made stale by a re-release is archived with its archive time", async (t) => {
  t.mock.method(console, "warn", () => {});
  const archives = [];
  const prisma = {
    $transaction: async (run) => run(prisma),
    $queryRaw: async () => [{ acquired: true }],
    featureFlag: {
      updateMany: async ({ data }) => ({ count: data.removalTaskId === 99 ? 0 : 1 }),
      findMany: async () => [{ key: "htpr-1-example", releasedAt: new Date(0), mode: "EVERYONE", keep: false, removalTaskId: null }],
    },
    project: { findFirst: async () => ({ uniqueIdentifier: "HTPR", section: [{ id: 4389, section_title: "Backlog" }] }) },
    label: { findFirst: async () => null },
    task: {
      findFirst: async () => null,
      update: async (query) => { archives.push(query); },
    },
  };
  const { GET } = loadModule("src/app/api/cron/feature-flag-removals/route.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/cronAuthorization": { hasValidCronAuthorization: () => true },
    "@/lib/flags": { FEATURE_FLAG_KEYS: ["htpr-1-example"], RETIRED_FEATURE_FLAG_KEYS: new Set(), FEATURE_FLAG_ADMIN_URL: "https://example.test/flags" },
    "@/lib/flags/removal": {
      FLAG_REMOVAL_TICKETS_PER_RUN: 1,
      PENDING_REMOVAL_TASK_ID: -1,
      removalProfile: () => ({}),
      removalWindowForFlag: () => 1,
      selectDueFlags: (flags) => flags,
    },
    "@/utils/controllers/tasks/createTaskCore": { createProvisionedTaskCore: async () => ({ task: { id: 99 } }) },
    "@/lib/mcp/tasks/agentMutationLeaseAdoption": { withAdoptedAgentMutationLease: (_prisma, _agent, run) => run() },
  });

  const response = await GET(new Request("https://example.test/api/cron/feature-flag-removals"));
  assert.deepEqual(await response.json(), { filed: 0, keys: [], failed: [], deferred: 0 });
  assert.equal(archives.length, 1);
  assert.deepEqual(archives[0].where, { id: 99 });
  assert.equal(archives[0].data.status, "Archive");
  assert.ok(archives[0].data.archivedAt instanceof Date);
});

test("the state machine guards hold across src with nothing grandfathered", async () => {
  const { scanTree } = await import("../scripts/check-state-machine-guards.mjs");
  assert.deepEqual(scanTree(), []);
  assert.deepEqual(require("../scripts/state-machine-guards-baseline.json"), {});
});
