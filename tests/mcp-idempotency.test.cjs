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
const failures = [
  ["unexpected error", () => { throw new Error("socket closed"); }, true],
  ["database error", () => { throw Object.assign(new Error("timeout"), { clientVersion: "7" }); }, true],
  ["server error", () => { throw new refusalModule.ServerError("half saved"); }, true],
  ["refusal after write", (keep) => { keep(); throw new refusalModule.RefusalError({ status: 404, reason: "not_found", message: "Gone" }); }, true],
  ["refusal before write", () => { throw new refusalModule.RefusalError({ status: 403, reason: "forbidden", message: "No" }); }, false],
  ["validation error before write", () => { throw new PolicyError("Too long"); }, false],
];

for (const [name, fail, held] of failures) {
  test(`${name} ${held ? "keeps" : "releases"} the key`, async () => {
    const redis = makeNxRedis();
    const { withIdempotency } = loadModule("src/lib/mcp/idempotency/idempotencyStore.ts", {
      "@/lib/redis": { getRedis: async () => redis }, "@/lib/api/refusal": refusalModule,
      "./authorizeReplay": { authorizeIdempotencyReplay: async () => {} },
    });
    const body = { title: "A" };
    await assert.rejects(withIdempotency("create_task", 6, "k", body, async (keep) => fail(keep)));
    if (held) {
      const { response, body: err } = await refusalFrom(async () => redis, "k", body, mustNotRun);
      assert.equal(response.status, 409); assert.equal(err.code, "idempotency_outcome_unknown");
    } else {
      assert.deepEqual(await withIdempotency("create_task", 6, "k", body, async () => ({ task: { id: 3 } })), { task: { id: 3 } });
    }
  });
}

const teamScope = { teamId: "team", accessBinding: "owner:account:1" };
function loadOperation(file, { redis, prisma, scope = null, stubs = {} }) {
  const { POST } = loadModule(file, {
    "@/lib/redis": { getRedis: async () => redis }, "@/lib/prisma": { default: prisma },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false }, "@/lib/agents/crossTeam": { crossTeamProjectFence: async () => null },
    "@/lib/realtime/server": { broadcastBoardChange: () => {} }, "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (h) => h, checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: "agent-1", teamScope: scope }),
      readMcpRouteJsonBody: async (r) => ({ ok: true, body: await r.json() }),
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}), projectContentAccessWhere: () => ({}), savedViewBoardAccessWhere: () => ({}) },
    ...stubs,
  });
  return async (body, { key = "k", projectId = "15" } = {}) => {
    const res = await POST(new Request("http://localhost/api/mcp/write", {
      method: "POST", headers: { "content-type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ projectId }) });
    return { status: res.status, headers: res.headers, body: await res.json() };
  };
}

function labelBoard(options = {}) {
  const labels = [], access = { allowed: true }, redis = options.redis ?? makeNxRedis();
  const send = loadOperation("src/lib/mcp/operations/projects/[projectId]/labels/operation.ts", {
    redis, scope: options.scope,
    prisma: {
      project: { findFirst: async ({ where }) => (access.allowed ? { id: where.id } : null) },
      label: {
        findFirst: async ({ where }) => labels.find((r) => r.projectId === where.projectId && r.value === where.value) ?? null,
        create: async ({ data }) => { const row = { id: labels.length + 1, ...data }; labels.push(row); return row; },
      },
    },
    stubs: { "@/lib/mcp/auth": { createUnauthorizedResponse: () => null }, "@/lib/mcp/tasks/services": { validateProjectAccess: async () => ({ error: null }) } },
  });
  return { send, labels, access };
}

test("label create replays once, refuses cross-board reuse, frees key on refusal, checks team access, and returns 503 on Redis outage", async (context) => {
  context.mock.method(console, "warn", () => {});
  const { send, labels } = labelBoard();
  const first = await send({ name: "Bug" });
  const retry = await send({ name: "Bug" });
  assert.equal(first.status, 201); assert.equal(retry.status, 201);
  assert.deepEqual(retry.body, { ...first.body, idempotent_replayed: true }); assert.equal(labels.length, 1);
  const other = await send({ name: "Bug" }, { projectId: "16" });
  assert.equal(other.status, 422); assert.equal(other.body.code, "idempotency_key_mismatch");
  const free = labelBoard();
  await free.send({ name: "Bug" }, { key: null });
  assert.equal((await free.send({ name: "Bug" })).body.details.code, "duplicate");
  assert.equal((await free.send({ name: "Docs" })).status, 201);
  const scoped = labelBoard({ scope: teamScope });
  await scoped.send({ name: "Bug" });
  assert.equal((await scoped.send({ name: "Bug" })).body.idempotent_replayed, true);
  scoped.access.allowed = false; assert.equal((await scoped.send({ name: "Bug" })).status, 404);
  const down = labelBoard({ redis: { ...makeNxRedis(), get: async () => { throw new Error("Redis unavailable"); } } });
  const outage = await down.send({ name: "Bug" });
  assert.equal(outage.status, 503); assert.equal(outage.headers.get("Retry-After"), "2");
  assert.equal(outage.body.code, "idempotency_store_unavailable"); assert.equal(down.labels.length, 0);
});

test("webhook create replays sealed signing key and withIdempotentResponse passes RefusalError through", async () => {
  const redis = makeNxRedis(); let created = 0;
  const send = loadOperation("src/lib/mcp/operations/webhooks/operation.ts", {
    redis, prisma: {
      project: { findFirst: async () => ({ id: 15 }) },
      webhookSubscription: { count: async () => created, create: async ({ data }) => ({ id: "hook-1", active: true, createdAt: new Date(0), lastDeliveryAt: null, lastDeliveryOk: null, ...data, _c: ++created }) },
    },
    stubs: {
      "@/lib/agentWebhooks/management": { AgentWebhookInputError: class extends Error {} },
      "@/lib/mcp/webhooks/ssrfGuard": { assertSafeWebhookTarget: async () => ({ ok: true }) },
      "@/lib/webhooks/signingKeyStore": {
        sealWebhookSigningKey: (p) => `sealed:${Buffer.from(p).toString("base64")}`,
        openWebhookSigningKey: (s) => Buffer.from(s.slice(7), "base64").toString(), webhookSigningKeyHint: () => "hint",
      },
    },
  });
  const body = { project_id: 15, url: "https://receiver.example.invalid/hook" };
  const first = await send(body), retry = await send(body);
  assert.equal(first.status, 201); assert.equal(retry.body.secret, first.body.secret);
  assert.equal(retry.body.idempotent_replayed, true); assert.equal(created, 1);
  assert.equal([...redis.values.values()].some((r) => r.includes(first.body.secret)), false);
  const { withIdempotentResponse } = loadModule("src/lib/mcp/idempotency/idempotentResponse.ts", {
    "@/lib/redis": { getRedis: async () => redis }, "@/lib/api/refusal": refusalModule,
    "./authorizeReplay": { authorizeIdempotencyReplay: async () => {} },
  });
  const refusal = new refusalModule.RefusalError({ status: 409, reason: "ambiguous", message: "Two tickets match" });
  for (const key of [null, "k"]) {
    await assert.rejects(withIdempotentResponse({
      request: new Request("http://localhost/api/mcp/write", { headers: key ? { "Idempotency-Key": key } : {} }),
      operation: "move_task", ctx: { user: { id: 6 }, agentId: null, teamScope: null }, projectId: 15, requestBody: {},
    }, async () => { throw refusal; }), (e) => e === refusal);
  }
});
