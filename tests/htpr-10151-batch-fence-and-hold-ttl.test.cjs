const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const intentKey = (id) => `ai-batch-hold:v1:${id}`;
const gatewayKey = (id) => `ai-batch-gateway:v1:${id}`;

function memoryRedis() {
  const values = Object.create(null);
  const ttls = Object.create(null);
  const dels = [];
  const forget = (key) => {
    const existed = key in values;
    delete values[key];
    delete ttls[key];
    return existed ? 1 : 0;
  };
  return {
    values,
    ttls,
    dels,
    get: async (key) => (key in values ? values[key] : null),
    set: async (key, value, mode, ttl, nx) => {
      assert.equal(mode, "EX");
      assert.equal(typeof ttl, "number");
      if (nx === "NX" && key in values) return null;
      values[key] = value;
      ttls[key] = ttl;
      return "OK";
    },
    del: async (key) => {
      dels.push(key);
      return forget(key);
    },
    eval: async (script, numKeys, key, expected) => {
      assert.equal(numKeys, 1);
      assert.match(script, /"DEL"/);
      return key in values && values[key] === expected ? forget(key) : 0;
    },
  };
}

function loadBatchHold(options = {}) {
  const redis = memoryRedis();
  const settles = [];
  const hold = loadModule("src/lib/ai/spend/batchHold.ts", {
    "@/lib/redis": { getRedis: async () => redis },
    "@/lib/aiAllowancePolicy": { aiAllowancePeriod: () => ({ ttlSeconds: options.ttlSeconds ?? 120 }) },
    "@/app/api/ai/_lib/byokKeys": { getTeamGatewayFunding: async () => ({ source: "shared", apiKey: "vck_fixture" }) },
    "@/app/api/ai/_lib/planAllowancePolicy": { resolveTeamAllowancePolicy: async () => ({ mode: "plan" }) },
    "@/app/api/ai/_lib/sharedAllowance": {
      modelPricing: async () => ({ inputUsdPerToken: 0.000001, outputUsdPerToken: 0.000002 }),
      modelCostUsd: () => 0,
      reservePlanAllowance: async (args) => {
        options.onReserve?.(args, redis);
        return { id: args.reservationId };
      },
      settlePlanAllowance: async (reservation, amountUsd, kind) => {
        settles.push([reservation.id, amountUsd, kind]);
      },
    },
  });
  return { ...hold, redis, settles };
}

function holdArgs(idempotencyKey) {
  return {
    idempotencyKey,
    teamId: "team-1",
    userId: 7,
    gatewayKey: "vck_fixture",
    model: "anthropic/claude-haiku-5.5",
    requests: [{ prompt: "Summarise the thread", instructions: "Be brief", maxOutputTokens: 10 }],
  };
}

function loadCollector() {
  const options = {};
  const row = {
    id: "batch-1",
    gatewayBatchId: "gw-1",
    kind: "smart-label",
    teamId: "team-1",
    userId: 7,
    model: "anthropic/claude-haiku-5.5",
    items: {},
    createdAt: new Date(),
    status: "pending",
    claimedAt: null,
    completedAt: null,
    lastCheckedAt: null,
  };
  const matchesClaim = (clause) => {
    if (!clause) return false;
    if (clause.claimedAt === undefined) return true;
    if (!(row.claimedAt instanceof Date)) return false;
    return clause.claimedAt instanceof Date
      ? row.claimedAt.getTime() === clause.claimedAt.getTime()
      : row.claimedAt.getTime() < clause.claimedAt.lt.getTime();
  };
  const prisma = {
    aiBatch: {
      findMany: async () => [{ ...row }],
      update: async ({ data }) => {
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({ where, data }) => {
        const clause = where.OR ? where.OR.find((candidate) => candidate.status === row.status) : where;
        if (!matchesClaim(clause)) return { count: 0 };
        Object.assign(row, data);
        if (data.status === "applying" && options.reclaim) row.claimedAt = new Date(data.claimedAt.getTime() + 1);
        return { count: 1 };
      },
    },
    slackWatchedThread: { findMany: async () => [] },
  };
  const collect = loadModule("src/lib/ai/batch/collectBatches.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/app/api/ai/_lib/aiUsage": { logAiUsage: async () => {} },
    "@/app/api/ai/_lib/byokKeys": { getTeamGatewayApiKey: async () => "vck_fixture" },
    "@/app/api/ai/_lib/sharedAllowance": { modelPricing: async () => null, modelCostUsd: () => 0 },
    "@/lib/ai/batch/gatewayBatch": { gatewayBatchState: async () => "completed", gatewayBatchOutcomes: async () => [] },
    "@/lib/ai/labelClassifier": {
      getAiActor: async () => ({ id: 1 }),
      classifyLabelItemInstantly: async () => {},
      applyAiLabelVerdict: async () => "applied",
    },
    "@/lib/ai/spend/batchHold": { settleHeldBatch: async () => {} },
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 100 } },
    "@/lib/crypto/byokCipher": {},
    "@/lib/slack/threadSummary": { buildSlackThreadSummaryComment: () => "" },
    "@/utils/controllers/comments/createCommentService": { createCommentService: async () => ({ id: 1 }) },
  });
  return { collect, row, options };
}

test("a collector that lost the applying claim never finalises the batch", async () => {
  const stale = loadCollector();
  stale.options.reclaim = true;
  const result = await stale.collect.collectBatches();
  assert.equal(result.completed, 0);
  assert.equal(stale.row.status, "applying");
  assert.equal(stale.row.completedAt, null);
});

test("the collector that still holds the claim finalises the batch", async () => {
  const owner = loadCollector();
  const result = await owner.collect.collectBatches();
  assert.equal(result.completed, 1);
  assert.equal(owner.row.status, "completed");
  assert.ok(owner.row.completedAt instanceof Date);
});

for (const takeover of [
  { status: "reserving", owner: "second-worker" },
  { status: "held", reservation: { id: "res-2" }, estimateMicroUsd: 12 },
]) {
  test(`a failed reservation keeps a ${takeover.status} key another worker now owns`, async () => {
    const newer = JSON.stringify(takeover);
    const hold = loadBatchHold({
      onReserve: (_args, redis) => {
        redis.values[intentKey("hold-1")] = newer;
        throw new Error("Allowance reserve failed");
      },
    });
    await assert.rejects(hold.holdPlanBatch(holdArgs("hold-1")), /Allowance reserve failed/);
    assert.equal(hold.redis.values[intentKey("hold-1")], newer);
    assert.deepEqual(hold.redis.dels, []);
  });
}

test("a month-end hold and its gateway pointer outlive the allowance period", async () => {
  const hold = loadBatchHold({ ttlSeconds: 120 });
  await hold.holdPlanBatch(holdArgs("hold-2"));
  await hold.rememberBatchGateway("hold-2", "gw-2");
  assert.equal(hold.MIN_BATCH_HOLD_TTL_SECONDS, 48 * 60 * 60);
  assert.ok(hold.redis.ttls[intentKey("hold-2")] >= hold.MIN_BATCH_HOLD_TTL_SECONDS);
  assert.ok(hold.redis.ttls[gatewayKey("gw-2")] >= hold.MIN_BATCH_HOLD_TTL_SECONDS);
});

test("release settles only a held intent and leaves every other key in place", async () => {
  const hold = loadBatchHold();
  const { values } = hold.redis;
  values[intentKey("held")] = JSON.stringify({ status: "held", reservation: { id: "res-1" }, estimateMicroUsd: 9 });
  values[intentKey("settled")] = JSON.stringify({ status: "settled", reservation: { id: "res-2" }, estimateMicroUsd: 9 });
  values[intentKey("reserving")] = JSON.stringify({ status: "reserving", owner: "second-worker" });
  await hold.releasePlanBatch("held");
  await hold.releasePlanBatch("settled");
  await hold.releasePlanBatch("reserving");
  await hold.releasePlanBatch("missing");
  assert.deepEqual(hold.settles, [["res-1", 0, "error"]]);
  assert.equal(intentKey("held") in values, false);
  assert.equal(intentKey("settled") in values, true);
  assert.equal(intentKey("reserving") in values, true);
  assert.deepEqual(hold.redis.dels, []);
});
