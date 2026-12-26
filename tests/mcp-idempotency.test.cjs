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
    for (const key of ["client-key", `mcp-invocation-${"a".repeat(64)}`]) {
      const { response, body } = await refusalFrom(getRedis, key, { title: "A" }, mustNotRun);
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("Retry-After"), "2");
      assert.equal(body.code, "idempotency_store_unavailable");
      assert.equal(body.status, 503);
    }

    const { withIdempotency } = loadStore(getRedis);
    let writes = 0;
    const result = await withIdempotency("create_task", 6, null, { title: "A" }, async () => {
      writes += 1;
      return { task: { id: 7 } };
    });
    assert.deepEqual(result, { task: { id: 7 } });
    assert.equal(writes, 1);
  }
});

class PolicyError extends Error {}

const failures = {
  "an unexpected error": { fail: () => { throw new Error("socket closed"); }, held: true },
  "a database error": { fail: () => { throw Object.assign(new Error("timeout"), { clientVersion: "7" }); }, held: true },
  "a server error": { fail: () => { throw new refusalModule.ServerError("half saved"); }, held: true },
  "a refusal after the write landed": {
    fail: (keepClaim) => {
      keepClaim();
      throw new refusalModule.RefusalError({ status: 404, reason: "not_found", message: "Gone" });
    },
    held: true,
  },
  "a refusal before the write": {
    fail: () => { throw new refusalModule.RefusalError({ status: 403, reason: "forbidden", message: "No" }); },
    held: false,
  },
  "a validation error before the write": { fail: () => { throw new PolicyError("Too long"); }, held: false },
};

for (const [name, { fail, held }] of Object.entries(failures)) {
  test(`${name} ${held ? "keeps" : "releases"} the key`, async () => {
    const redis = makeNxRedis();
    const { withIdempotency } = loadModule("src/lib/mcp/idempotency/idempotencyStore.ts", {
      "@/lib/redis": { getRedis: async () => redis },
      "@/lib/api/refusal": refusalModule,
      "./authorizeReplay": { authorizeIdempotencyReplay: async () => {} },
    });
    const body = { title: "A" };
    await assert.rejects(withIdempotency("create_task", 6, "k", body, async (keepClaim) => fail(keepClaim)));

    if (held) {
      const { response, body: refusal } = await refusalFrom(async () => redis, "k", body, mustNotRun);
      assert.equal(response.status, 409);
      assert.equal(refusal.code, "idempotency_outcome_unknown");
    } else {
      const retried = await withIdempotency("create_task", 6, "k", body, async () => ({ task: { id: 3 } }));
      assert.deepEqual(retried, { task: { id: 3 } });
    }
  });
}

const teamScope = { teamId: "team", accessBinding: "owner:account:1" };

function loadOperation(file, { redis, prisma, scope = null, stubs = {} }) {
  const { POST } = loadModule(file, {
    "@/lib/redis": { getRedis: async () => redis },
    "@/lib/prisma": { default: prisma },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/agents/crossTeam": { crossTeamProjectFence: async () => null },
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: "agent-1", teamScope: scope }),
      readMcpRouteJsonBody: async (request) => ({ ok: true, body: await request.json() }),
    },
    "@/utils/controllers/projects/getAllIncludes": {
      getProjectWhere: () => ({}),
      projectContentAccessWhere: () => ({}),
      savedViewBoardAccessWhere: () => ({}),
    },
    ...stubs,
  });
  return async (body, { key = "k", projectId = "15" } = {}) => {
    const response = await POST(
      new Request("http://localhost/api/mcp/write", {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ projectId }) },
    );
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
}

function labelBoard(options = {}) {
  const labels = [];
  const access = { allowed: true };
  const redis = options.redis ?? makeNxRedis();
  const send = loadOperation("src/lib/mcp/operations/projects/[projectId]/labels/operation.ts", {
    redis,
    scope: options.scope,
    prisma: {
      project: { findFirst: async ({ where }) => (access.allowed ? { id: where.id } : null) },
      label: {
        findFirst: async ({ where }) => labels.find((row) => row.projectId === where.projectId && row.value === where.value) ?? null,
        create: async ({ data }) => {
          const row = { id: labels.length + 1, ...data };
          labels.push(row);
          return row;
        },
      },
    },
    stubs: {
      "@/lib/mcp/auth": { createUnauthorizedResponse: () => null },
      "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({ error: null }) },
    },
  });
  return { send, labels, access };
}

test("a retried label create returns the first answer instead of a duplicate refusal", async () => {
  const { send, labels } = labelBoard();
  const first = await send({ name: "Bug" });
  const retry = await send({ name: "Bug" });
  assert.equal(first.status, 201);
  assert.equal(retry.status, 201);
  assert.deepEqual(retry.body, { ...first.body, idempotent_replayed: true });
  assert.equal(labels.length, 1);
});

test("a key used on one board is refused on another board", async () => {
  const { send, labels } = labelBoard();
  await send({ name: "Bug" });
  const other = await send({ name: "Bug" }, { projectId: "16" });
  assert.equal(other.status, 422);
  assert.equal(other.body.code, "idempotency_key_mismatch");
  assert.equal(labels.length, 1);
});

test("a refused label create frees its key and requests without a key are unchanged", async () => {
  const { send, labels } = labelBoard();
  await send({ name: "Bug" }, { key: null });
  assert.equal((await send({ name: "Bug" })).body.details.code, "duplicate");
  assert.equal((await send({ name: "Docs" })).status, 201);
  assert.deepEqual(labels.map(({ value }) => value), ["Bug", "Docs"]);
});

test("a team-scoped replay checks board access again", async () => {
  const { send, access } = labelBoard({ scope: teamScope });
  await send({ name: "Bug" });
  assert.equal((await send({ name: "Bug" })).body.idempotent_replayed, true);
  access.allowed = false;
  assert.equal((await send({ name: "Bug" })).status, 404);
});

test("a keyed route answers 503 while Redis is down and writes nothing", async (context) => {
  context.mock.method(console, "warn", () => {});
  const { send, labels } = labelBoard({
    redis: { ...makeNxRedis(), get: async () => { throw new Error("Redis unavailable"); } },
  });
  const { status, headers, body } = await send({ name: "Bug" });
  assert.equal(status, 503);
  assert.equal(headers.get("Retry-After"), "2");
  assert.equal(body.code, "idempotency_store_unavailable");
  assert.equal(labels.length, 0);
});

test("a retried webhook create returns the same signing key without storing it in the clear", async () => {
  const redis = makeNxRedis();
  let created = 0;
  const send = loadOperation("src/lib/mcp/operations/webhooks/operation.ts", {
    redis,
    prisma: {
      project: { findFirst: async () => ({ id: 15 }) },
      webhookSubscription: {
        count: async () => created,
        create: async ({ data }) => {
          created += 1;
          return { id: "hook-1", active: true, createdAt: new Date(0), lastDeliveryAt: null, lastDeliveryOk: null, ...data };
        },
      },
    },
    stubs: {
      "@/lib/agentWebhooks/management": { AgentWebhookInputError: class extends Error {} },
      "@/lib/mcp/webhooks/ssrfGuard": { assertSafeWebhookTarget: async () => ({ ok: true }) },
      "@/lib/webhooks/signingKeyStore": {
        sealWebhookSigningKey: (plain) => `sealed:${Buffer.from(plain).toString("base64")}`,
        openWebhookSigningKey: (sealed) => Buffer.from(sealed.slice(7), "base64").toString(),
        webhookSigningKeyHint: () => "hint",
      },
    },
  });
  const body = { project_id: 15, url: "https://receiver.example.invalid/hook" };
  const first = await send(body);
  const retry = await send(body);
  assert.equal(first.status, 201);
  assert.equal(retry.body.secret, first.body.secret);
  assert.equal(retry.body.idempotent_replayed, true);
  assert.equal(created, 1);
  assert.equal([...redis.values.values()].some((record) => record.includes(first.body.secret)), false);
});
