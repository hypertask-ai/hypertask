const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadStore(getRedis) {
  return loadModule("src/lib/mcp/idempotency/idempotencyStore.ts", {
    "@/lib/redis": { getRedis },
  });
}

test("normalizes idempotency keys", () => {
  const { normalizeIdempotencyKey } = loadStore(async () => {
    throw new Error("Redis must not be used by this pure test");
  });

  assert.equal(normalizeIdempotencyKey(null), null);
  assert.equal(normalizeIdempotencyKey(undefined), null);
  assert.equal(normalizeIdempotencyKey(""), null);
  assert.equal(normalizeIdempotencyKey("   "), null);
  assert.equal(normalizeIdempotencyKey("  retry-123  "), "retry-123");
  assert.equal(normalizeIdempotencyKey("x".repeat(256)), "x".repeat(256));
  assert.throws(
    () => normalizeIdempotencyKey("x".repeat(257)),
    /at most 256 characters/,
  );
});

test("creates stable, operation-scoped Redis keys", () => {
  const { createIdempotencyRedisKey } = loadStore(async () => {
    throw new Error("Redis must not be used by this pure test");
  });

  const first = createIdempotencyRedisKey("create_task", 6, "client-key");

  assert.equal(first, createIdempotencyRedisKey("create_task", 6, "client-key"));
  for (const other of [
    ["create_comment", 6, "client-key"],
    ["create_task", 7, "client-key"],
    ["create_task", 6, "other-key"],
    ["create_task", 6, "client-key", "agent"],
  ]) {
    assert.notEqual(first, createIdempotencyRedisKey(...other));
  }
});

test("caches a successful response for 24 hours and flags replays", async () => {
  const values = new Map();
  const setCalls = [];
  const redis = {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value, ...options) => {
      if (options.includes("NX") && values.has(key)) return null;
      values.set(key, value);
      setCalls.push({ key, value, options });
      return "OK";
    },
    del: async (key) => {
      values.delete(key);
      return 1;
    },
  };
  const { withIdempotency } = loadStore(async () => redis);
  let producerCalls = 0;
  const producer = async () => {
    producerCalls += 1;
    return { task: { id: 42 } };
  };

  const first = await withIdempotency(
    "create_task",
    6,
    "client-key",
    { title: "Task" },
    producer,
  );
  const replay = await withIdempotency(
    "create_task",
    6,
    "client-key",
    { title: "Task" },
    producer,
  );

  assert.deepEqual(first, { task: { id: 42 } });
  assert.deepEqual(replay, {
    task: { id: 42 },
    idempotent_replayed: true,
  });
  assert.equal(producerCalls, 1);
  const publish = setCalls.find((c) => c.options.includes(86_400));
  assert.ok(publish, "expected a 24h publish SET");
  assert.deepEqual(JSON.parse(publish.value).response, { task: { id: 42 } });
  const claim = setCalls.find((c) => c.options.includes("NX"));
  assert.ok(claim, "expected an NX pending-claim SET");
});

function makeNxRedis() {
  const values = new Map();
  return {
    values,
    get: async (key) => values.get(key) ?? null,
    set: async (key, value, ...options) => {
      const nx = options.includes("NX");
      if (nx && values.has(key)) return null;
      values.set(key, value);
      return "OK";
    },
    del: async (key) => {
      values.delete(key);
      return 1;
    },
  };
}

test("concurrent same-key requests run the producer exactly once", async () => {
  const redis = makeNxRedis();
  const { withIdempotency } = loadStore(async () => redis);

  let producerCalls = 0;
  let releaseProducer;
  const gate = new Promise((resolve) => {
    releaseProducer = resolve;
  });
  const slowProducer = async () => {
    producerCalls += 1;
    await gate;
    return { task: { id: 99 } };
  };
  const fastProducer = async () => {
    producerCalls += 1;
    return { task: { id: 99 } };
  };

  const first = withIdempotency("create_task", 6, "k", { t: "x" }, slowProducer);
  await new Promise((r) => setTimeout(r, 20));
  const secondP = withIdempotency("create_task", 6, "k", { t: "x" }, fastProducer);
  setTimeout(() => releaseProducer(), 50);

  const [firstRes, secondRes] = await Promise.all([first, secondP]);

  assert.equal(producerCalls, 1, "producer must run exactly once");
  assert.deepEqual(firstRes, { task: { id: 99 } });
  assert.deepEqual(secondRes, { task: { id: 99 }, idempotent_replayed: true });
});

const refusalModule = loadModule("src/lib/api/refusal.ts", {
  "@/lib/planLimits": { isPlanLimitReachedError: () => false },
});

async function refusalFrom(getRedis, key, body, producer) {
  const { withIdempotency } = loadModule("src/lib/mcp/idempotency/idempotencyStore.ts", {
    "@/lib/redis": { getRedis },
    "@/lib/api/refusal": refusalModule,
    "./authorizeReplay": { authorizeIdempotencyReplay: async () => {} },
  });
  const error = await withIdempotency("create_task", 6, key, body, producer).then(
    () => assert.fail("expected a refusal"),
    (caught) => caught,
  );
  const response = refusalModule.refusalResponse(refusalModule.refusalOf(error));
  assert.equal(response.headers.get("Content-Type"), "application/problem+json");
  return { response, body: await response.json() };
}

const mustNotRun = async () => assert.fail("the handler must not run");

test("refuses a reused key with a different body once the first write completed", async () => {
  const redis = makeNxRedis();
  const { withIdempotency } = loadStore(async () => redis);
  const run = () => withIdempotency("create_task", 6, "k", { title: "A" }, async () => ({ task: { id: 1 } }));
  await run();

  const { response, body } = await refusalFrom(async () => redis, "k", { title: "B" }, mustNotRun);
  assert.equal(response.status, 422);
  assert.equal(body.code, "idempotency_key_mismatch");
  assert.match(body.detail, /already used with a different request body/);
  assert.deepEqual(await run(), { task: { id: 1 }, idempotent_replayed: true });
});

test("refuses a reused key with a different body while the first write is in flight", async () => {
  const redis = makeNxRedis();
  const { withIdempotency } = loadStore(async () => redis);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = withIdempotency("create_task", 6, "k", { title: "A" }, async () => {
    await gate;
    return { task: { id: 1 } };
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  const { response, body } = await refusalFrom(async () => redis, "k", { title: "B" }, mustNotRun);
  assert.equal(response.status, 422);
  assert.equal(body.code, "idempotency_key_mismatch");
  release();
  assert.deepEqual(await first, { task: { id: 1 } });
});

test("a Redis outage refuses keyed writes and leaves unkeyed writes alone", async (context) => {
  context.mock.method(console, "warn", () => {});
  const fail = async () => { throw new Error("Redis unavailable"); };
  const outages = {
    connect: fail,
    read: async () => ({ ...makeNxRedis(), get: fail }),
    claim: async () => ({ ...makeNxRedis(), set: fail }),
  };
  for (const getRedis of Object.values(outages)) {
    const { response, body } = await refusalFrom(getRedis, "client-key", { title: "A" }, mustNotRun);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("Retry-After"), "2");
    assert.equal(body.code, "idempotency_store_unavailable");
    assert.equal(body.status, 503);

    const { withIdempotency } = loadStore(getRedis);
    for (const key of [null, `mcp-invocation-${"a".repeat(64)}`]) {
      let writes = 0;
      const result = await withIdempotency("create_task", 6, key, { title: "A" }, async () => {
        writes += 1;
        return { task: { id: 7 } };
      });
      assert.deepEqual(result, { task: { id: 7 } });
      assert.equal(writes, 1);
    }
  }
});
