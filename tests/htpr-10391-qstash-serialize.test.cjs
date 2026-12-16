const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

Object.assign(process.env, {
  QSTASH_TOKEN: "test-token",
  QSTASH_URL: "https://qstash.example.test",
  QSTASH_CALLBACK_BASE_URL: "https://app.example.test",
  QSTASH_CURRENT_SIGNING_KEY: "test-current",
  QSTASH_NEXT_SIGNING_KEY: "test-next",
});

function fakeRedis() {
  const data = new Map();
  const releases = [];
  return {
    data,
    releases,
    async set(key, value, ...flags) {
      if (flags.map(String).includes("NX") && data.has(key)) return null;
      data.set(key, String(value));
      return "OK";
    },
    async get(key) {
      return data.has(key) ? data.get(key) : null;
    },
    async del(key) {
      return data.delete(key) ? 1 : 0;
    },
    async incr(key) {
      const next = Number(data.get(key) ?? 0) + 1;
      data.set(key, String(next));
      return next;
    },
    async expire() {
      return 1;
    },
    async eval(script, keyCount, ...args) {
      assert.ok(keyCount === 1 || keyCount === 2);
      if (script.includes('"SET"')) {
        const [versionKey, messageKey, expectedVersion, messageId] = args;
        if (data.get(versionKey) !== expectedVersion) return 0;
        data.set(messageKey, messageId);
        return 1;
      }
      const [lock, token] = args;
      releases.push({ lock, token });
      if (data.get(lock) !== token) return 0;
      data.delete(lock);
      return 1;
    },
  };
}

function loadQueue({ redis = fakeRedis(), onPublish = async () => {} } = {}) {
  const published = [];
  const cancelled = [];
  const client = {
    messages: {
      cancel: async (ids) => {
        cancelled.push(...ids);
        return { cancelled: ids.length };
      },
    },
    publishJSON: async (payload) => {
      const messageId = `msg-${published.length + 1}`;
      published.push({ ...payload, messageId });
      await onPublish(payload, messageId);
      return { messageId };
    },
  };
  const queue = loadModule(
    "src/lib/qstash.ts",
    {
      "./premergeStubs": { premergeStubEnabled: () => false },
      "@/lib/redis": { getRedis: async () => redis },
      "@upstash/qstash/nextjs": {},
      "@upstash/qstash": { Client: class { constructor() { return client; } } },
    },
    { cache: new Map() },
  );
  return { queue, redis, published, cancelled };
}

const PATH = "/api/queues/duedateQueue";
const MSG_KEY = `qstash:msgid:${PATH}:job-1`;

test("rapid reschedules apply the latest schedule instead of dropping it", async () => {
  const h = loadQueue();
  const opts = { path: PATH, jobId: "job-1", body: { due: 1 } };
  const [, second] = await Promise.all([
    h.queue.scheduleJobById({ ...opts, notBefore: 100 }),
    h.queue.scheduleJobById({ ...opts, notBefore: 200 }),
  ]);
  assert.ok(second?.messageId);
  assert.equal(h.redis.data.get(MSG_KEY), second.messageId);
  assert.equal(h.published.at(-1).notBefore, 200);
});

test("a concurrent cancel is not resurrected by an in-flight schedule", async () => {
  let releasePublish;
  let publishStarted;
  const publishGate = new Promise((resolve) => { releasePublish = resolve; });
  const started = new Promise((resolve) => { publishStarted = resolve; });
  const h = loadQueue({
    onPublish: async () => {
      publishStarted();
      await publishGate;
    },
  });
  const scheduling = h.queue.scheduleJobById({ path: PATH, jobId: "job-1", body: {} });
  await started;
  const cancelling = h.queue.cancelJobById("job-1", PATH);
  await Promise.resolve();
  releasePublish();
  await Promise.all([scheduling, cancelling]);
  assert.equal(h.redis.data.get(MSG_KEY), undefined);
  assert.ok(h.cancelled.includes("msg-1"));
});

test("an expired lock holder never deletes a newer owner's lock", async () => {
  const redis = fakeRedis();
  const lock = `qstash:lock:${PATH}:job-1`;
  const h = loadQueue({
    redis,
    onPublish: async () => {
      redis.data.set(lock, "newer-owner");
    },
  });
  await h.queue.scheduleJobById({ path: PATH, jobId: "job-1", body: {} });
  assert.equal(redis.data.get(lock), "newer-owner");
  assert.equal(redis.releases.length, 1);
  assert.equal(redis.releases[0].lock, lock);
  assert.notEqual(redis.releases[0].token, "newer-owner");
});
