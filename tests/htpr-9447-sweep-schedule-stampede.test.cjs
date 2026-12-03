const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");
const { fakeExpiringRedis } = require("./helpers/fake-expiring-redis.cjs");

class QstashRatelimitError extends Error {
  constructor() {
    super('Exceeded burst rate limit. {"limit":"120","remaining":"0"}');
    this.name = "QstashRatelimitError";
  }
}

function burstLimitedQstash(limit = 120) {
  const calls = [];
  return {
    calls,
    async create(schedule) {
      calls.push(schedule);
      await new Promise((resolve) => setImmediate(resolve));
      if (calls.length > limit) throw new QstashRatelimitError();
      return { scheduleId: schedule.scheduleId };
    },
  };
}

function boot(t, { create, redis, callbackBase = () => "https://app.example.test" }) {
  for (const [key, value] of Object.entries({
    NEXT_RUNTIME: "nodejs",
    NODE_ENV: "production",
    VERCEL_ENV: "production",
    QSTASH_AUTO_REGISTER_SWEEP: undefined,
    QSTASH_SWEEP_SCHEDULE_ID: undefined,
  })) {
    const previous = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  t.mock.method(console, "info", () => {});
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args));
  const { register } = load("src/instrumentation.ts", {
    "@/lib/qstash": {
      qstashCallbackBase: callbackBase,
      getQstashClient: () => ({ schedules: { create } }),
    },
    "@/lib/redis": { getRedis: async () => redis },
  });
  return { register, errors };
}

test("a scanner burst of 300 cold starts registers the sweep schedule once and logs nothing", async (t) => {
  const qstash = burstLimitedQstash();
  const redis = fakeExpiringRedis();
  const { register, errors } = boot(t, { create: qstash.create, redis });

  await Promise.all(Array.from({ length: 300 }, () => register()));

  assert.equal(qstash.calls.length, 1);
  assert.deepEqual(errors, []);
  assert.deepEqual(redis.ttls(), [3600]);
});

test("a rate-limited registration is tried once per minute, not once per cold start", async (t) => {
  let healthy = false;
  const calls = [];
  const create = async (schedule) => {
    calls.push(schedule);
    if (!healthy) throw new QstashRatelimitError();
    return { scheduleId: schedule.scheduleId };
  };
  const redis = fakeExpiringRedis();
  const { register, errors } = boot(t, { create, redis });

  await Promise.all(Array.from({ length: 50 }, () => register()));
  assert.equal(calls.length, 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0][1].name, "QstashRatelimitError");
  assert.deepEqual(redis.ttls(), [60]);

  redis.advance(59);
  await register();
  assert.equal(calls.length, 1);

  healthy = true;
  redis.advance(1);
  await Promise.all(Array.from({ length: 50 }, () => register()));
  assert.equal(calls.length, 2);
  assert.equal(errors.length, 1);
  assert.deepEqual(redis.ttls(), [3600]);
});

test("a changed schedule destination registers on the next cold start", async (t) => {
  const qstash = burstLimitedQstash();
  const redis = fakeExpiringRedis();
  let base = "https://app.example.test";
  const { register } = boot(t, { create: qstash.create, redis, callbackBase: () => base });

  await register();
  base = "https://moved.example.test";
  await register();

  assert.deepEqual(
    qstash.calls.map((schedule) => schedule.destination),
    ["https://app.example.test/api/queues/sweep", "https://moved.example.test/api/queues/sweep"],
  );
});

test("the sweep schedule refreshes once the hourly claim expires", async (t) => {
  const qstash = burstLimitedQstash();
  const redis = fakeExpiringRedis();
  const { register } = boot(t, { create: qstash.create, redis });

  await register();
  redis.advance(3599);
  await register();
  assert.equal(qstash.calls.length, 1);
  redis.advance(1);
  await register();
  assert.equal(qstash.calls.length, 2);
});
