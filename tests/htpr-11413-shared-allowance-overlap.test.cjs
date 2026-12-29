const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const pricing = { inputUsdPerToken: 0, outputUsdPerToken: 0.00001 };
const prompt = [{ role: "user", content: [{ type: "text", text: "hello" }] }];
const usage = { inputTokens: { total: 0 }, outputTokens: { total: 100 } };
const legacyPolicy = { mode: "legacy", monthlyUsd: 1, dailyUsd: null, demoGlobal: false };

function harness() {
  const started = [];
  const evals = [];
  const gates = {};
  let generated = 0;
  const gated = (name) => {
    gates[name] = Promise.withResolvers();
    return (...args) => {
      started.push([name, ...args]);
      return gates[name].promise;
    };
  };
  const month = gated("month");
  const redis = {
    exists: () => month(),
    eval: async (...args) => {
      evals.push(args);
      return 1;
    },
  };
  const stubs = { "@/lib/redis": { getRedis: async () => redis }, "@/lib/ai/humanBoardActivity": {} };
  const billedAllowance = loadModule("src/app/api/ai/_lib/billedAllowance.ts", stubs);
  const helpers = loadModule("src/app/api/ai/_lib/sharedAllowanceHelpers.ts", stubs);
  const { createSharedAllowanceMiddleware } = loadModule("src/app/api/ai/_lib/sharedAllowance.ts", {
    ...stubs,
    "./billedAllowance": { ...billedAllowance, billedCostEnabled: gated("billed") },
    "./sharedAllowanceHelpers": { ...helpers, modelPricing: gated("pricing") },
  });
  const middleware = createSharedAllowanceMiddleware({
    allowanceUsd: 1,
    gatewayApiKey: "vck_shared",
    modelSlug: "test/model",
    resolvePolicy: gated("policy"),
  });
  const run = () => middleware.wrapGenerate({
    params: { maxOutputTokens: 1_000, prompt, providerOptions: { gateway: { tags: ["chat", "team:team-1"] } } },
    model: {},
    doGenerate: async () => {
      generated += 1;
      return { content: [], usage };
    },
  });
  return { evals, gates, helpers, run, names: () => started.map(([name]) => name).sort(), started, generatedCount: () => generated };
}

test("policy, billing flag and pricing reads all start before any resolves", async () => {
  const h = harness();
  const pending = h.run();
  await tick();
  assert.deepEqual(h.names(), ["billed", "policy", "pricing"]);
  assert.deepEqual(h.started.find(([name]) => name === "policy"), ["policy", "team-1"]);
  assert.deepEqual(h.started.find(([name]) => name === "pricing"), ["pricing", "test/model"]);

  h.gates.policy.resolve(legacyPolicy);
  h.gates.billed.resolve(false);
  await tick();
  assert.ok(h.names().includes("month"), "month setup does not wait for pricing");
  assert.equal(h.evals.length, 0);

  h.gates.month.resolve(1);
  h.gates.pricing.resolve(pricing);
  await pending;
  assert.equal(h.generatedCount(), 1);
});

const priority = ["policy", "billed", "month"];
const values = { policy: legacyPolicy, billed: false, month: 1 };

for (const [index, failing] of priority.entries()) {
  test(`a ${failing} failure wins over an earlier pricing failure`, async () => {
    const h = harness();
    const rejected = assert.rejects(h.run(), new RegExp(`^Error: ${failing} failed$`));
    h.gates.pricing.reject(new Error("pricing failed"));
    await tick();
    for (const name of priority.slice(0, index)) h.gates[name].resolve(values[name]);
    h.gates[failing].reject(new Error(`${failing} failed`));
    if (failing === "policy") h.gates.billed.reject(new Error("billed failed"));
    await rejected;
    assert.equal(h.evals.length, 0);
    assert.equal(h.generatedCount(), 0);
  });
}

test("a policy failure surfaces while pricing is still pending", async () => {
  const h = harness();
  const rejected = assert.rejects(h.run(), /^Error: policy failed$/);
  await tick();
  h.gates.policy.reject(new Error("policy failed"));
  h.gates.billed.resolve(false);
  await rejected;
});

test("a pricing failure alone stops the call before reserving", async () => {
  const h = harness();
  const rejected = assert.rejects(h.run(), /^Error: pricing failed$/);
  for (const name of priority) h.gates[name].resolve(values[name]);
  h.gates.pricing.reject(new Error("pricing failed"));
  await rejected;
  assert.equal(h.evals.length, 0);
  assert.equal(h.generatedCount(), 0);
});

test("the reservation amount and settlement identity stay the same", async () => {
  const h = harness();
  for (const name of priority) h.gates[name].resolve(values[name]);
  h.gates.pricing.resolve(pricing);
  await h.run();

  const [reserve, settle] = h.evals;
  const amount = h.helpers.estimateReservationMicroUsd({ maxOutputTokens: 1_000, pricing, prompt });
  assert.equal(h.evals.length, 2);
  assert.match(reserve[2], /^ai-allowance:\d{4}-\d{2}:team-1:committed$/);
  assert.equal(reserve[7], String(amount));
  assert.equal(reserve[8], "1000000");
  assert.ok(reserve[10].endsWith(`|${amount}`));
  assert.deepEqual(settle.slice(2, 4), reserve.slice(2, 4));
  assert.equal(settle[4], reserve[5]);
  assert.equal(settle[6], reserve[10]);
  assert.equal(settle[7], String(h.helpers.settledUsageMicroUsd(usage, pricing, amount)));
  assert.equal(settle[8], reserve[11]);
});
