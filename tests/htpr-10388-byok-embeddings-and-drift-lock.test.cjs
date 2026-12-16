const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const HTPR_10388_BYOK_OPENAI_EMBEDDINGS_FLAG = "htpr-10388-byok-openai-embeddings";

function taskRow() {
  return {
    id: "7",
    ticketNumber: "HTPR-7",
    title: "Launch the beta",
    descriptionText: "Ship it on Monday.",
    projectId: 15,
    creatorName: "QA Runner",
    status: "Normal",
    updatedAt: "2026-11-17T13:32:00.000Z",
    searchText: "HTPR-7 Launch the beta Ship it on Monday.",
    uniqueIndex: 7,
    projectTitle: "Product",
  };
}

function embeddingHarness(route) {
  const calls = [];
  const writes = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), authorization: init.headers.Authorization, body });
    return Response.json({
      data: body.input.map((_, index) => ({ index, embedding: Array(1536).fill(0.2) })),
      usage: { prompt_tokens: body.input.length, total_tokens: body.input.length },
    });
  };
  const helper = loadModule("src/utils/controllers/turbopuffer/turbopufferHelper.ts", {
    "@/lib/prisma": { default: {} },
    "@/lib/flags": {
      HTPR_10388_BYOK_OPENAI_EMBEDDINGS_FLAG,
      ...stubFlags({ [HTPR_10388_BYOK_OPENAI_EMBEDDINGS_FLAG]: true }),
    },
    "@/app/api/ai/_lib/aiUsage": { logAiUsage: async () => {} },
    "@/app/api/ai/_lib/boardMemoryContract": { buildCustomInstructionSearchFilters: () => [] },
    "@/utils/controllers/search/rankHits": {
      buildSearchStatusFilter: () => null,
      parseTicketSearchQuery: () => null,
      TRASHED_STATUSES: [],
    },
    "@/lib/ai/spend/embeddingRoute": {
      embeddingSpendMode: async () => route,
      withSpendCharge: async (_route, _teamId, _texts, run) => run(),
    },
    "@/lib/turbopuffer": {
      default: { namespace: (name) => ({ write: async (args) => writes.push({ name, ...args }) }) },
      turbopufferNamespaces: { task: { name: "tasks" }, comment: { name: "comments" }, page: { name: "pages" } },
    },
  });
  return { helper, calls, writes, restore: () => { globalThis.fetch = originalFetch; } };
}

test("a BYOK direct OpenAI key embeds writes at OpenAI with the direct model", async () => {
  const run = embeddingHarness({ mode: "customer-key", httpKey: "sk-direct-test-key" });
  try {
    await run.helper.upsertTaskRowsToTurbopuffer([taskRow()]);
    assert.equal(run.calls.length, 1);
    assert.equal(run.calls[0].url, "https://api.openai.com/v1/embeddings");
    assert.equal(run.calls[0].authorization, "Bearer sk-direct-test-key");
    assert.equal(run.calls[0].body.model, "text-embedding-3-small");
    const [written] = run.writes[0].upsert_rows;
    assert.equal(written.keywordOnly, false);
    assert.equal(written.vector[0], 0.2);
  } finally {
    run.restore();
  }
});

test("a BYOK direct OpenAI key embeds search queries at OpenAI", async () => {
  const run = embeddingHarness({ mode: "customer-key", httpKey: "sk-direct-test-key" });
  try {
    const vector = await run.helper.embedQueryForSearch("launch beta", "test", [15]);
    assert.equal(vector[0], 0.2);
    assert.equal(run.calls.length, 1);
    assert.equal(run.calls[0].url, "https://api.openai.com/v1/embeddings");
    assert.equal(run.calls[0].authorization, "Bearer sk-direct-test-key");
    assert.equal(run.calls[0].body.model, "text-embedding-3-small");
  } finally {
    run.restore();
  }
});

test("a BYOK gateway key still embeds through Vercel Gateway", async () => {
  const run = embeddingHarness({ mode: "customer-key", httpKey: "vck_gateway-test-key" });
  try {
    await run.helper.upsertTaskRowsToTurbopuffer([taskRow()]);
    assert.equal(run.calls.length, 1);
    assert.equal(run.calls[0].url, "https://ai-gateway.vercel.sh/v1/embeddings");
    assert.equal(run.calls[0].authorization, "Bearer vck_gateway-test-key");
    assert.equal(run.calls[0].body.model, "openai/text-embedding-3-small");
    const [written] = run.writes[0].upsert_rows;
    assert.equal(written.keywordOnly, false);
    assert.equal(written.vector[0], 0.2);
  } finally {
    run.restore();
  }
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function memoryRedis() {
  const values = new Map();
  return {
    values,
    get: async (key) => values.get(key) ?? null,
    set: async (key, value, ...options) => {
      if (options.includes("NX") && values.has(key)) return null;
      values.set(key, String(value));
      return "OK";
    },
    eval: async (_script, _count, key, token) => {
      if (values.get(key) !== token) return 0;
      values.delete(key);
      return 1;
    },
  };
}

function driftRoute(redis, runIndexDriftRepair) {
  return loadModule("src/app/api/cron/search-index-drift/route.ts", {
    "next/server": {
      NextResponse: { json: (body, init) => ({ body, status: init?.status ?? 200 }) },
    },
    "@/lib/cronAuthorization": {
      hasValidCronAuthorization: (header, secret) => Boolean(secret) && header === `Bearer ${secret}`,
    },
    "@/lib/flags": { FEATURE_FLAG_OWNER_USER_ID: 6 },
    "@/lib/redis": { getRedis: async () => redis },
    "@/lib/search/indexDrift": {
      commentCopyDrifted: () => false,
      emptyDriftState: () => ({ afterId: 0, found: 0, results: [] }),
      driftPassRecorded: () => false,
    },
    "@/lib/search/runIndexDriftRepair": {
      DRIFT_STATE_KEY: "search-index-drift:htpr-10388",
      postSearchIndexDriftCount: async () => true,
      runIndexDriftRepair,
    },
  });
}

test("overlapping drift runs serialize on one cursor lock", async (t) => {
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "drift-secret";
  t.after(() => {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  });
  const redis = memoryRedis();
  const started = deferred();
  const release = deferred();
  t.after(() => release.resolve());
  let runs = 0;
  const route = driftRoute(redis, async (state) => {
    runs += 1;
    if (runs === 1) {
      started.resolve();
      await release.promise;
    }
    return {
      state: { afterId: 7, found: 1, results: state.results, countPostedOn: state.countPostedOn },
      scanned: 1,
      reindexed: 1,
      passComplete: false,
      passFound: null,
      failed: [],
    };
  });
  const request = { headers: { get: (name) => (name === "authorization" ? "Bearer drift-secret" : null) } };
  const first = route.GET(request);
  await started.promise;
  assert.equal(runs, 1);
  const second = await route.GET(request);
  assert.equal(second.status, 200);
  assert.equal(second.body.skipped, "drift repair already running");
  assert.equal(runs, 1);
  release.resolve();
  const complete = await first;
  assert.equal(complete.status, 200);
  assert.equal(complete.body.afterId, 7);
  const next = await route.GET(request);
  assert.equal(next.status, 200);
  assert.equal(runs, 2);
});
