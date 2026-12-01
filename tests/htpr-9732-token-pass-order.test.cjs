const assert = require("node:assert/strict");
const test = require("node:test");
const ai = require("ai");
const { loadModule } = require("./helpers/loadModule.cjs");

const SHARED_KEY = "vck_fixture_shared_gateway";
const MANAGED_KEY = "vck_fixture_managed_gateway";
const CUSTOMER_KEY = "sk-ant-customer-fixture";
const AGENT_KEY = "sk-ant-agent-fixture";
const DIRECT_KEY = "sk-ant-platform-fixture";
const TOKEN_MODELS = ["deepseek/deepseek-v4.1-flash", "zai/glm-5.3-flash"];
const catalog = loadModule("src/lib/aiModelOptions.ts");
const providers = loadModule("src/lib/aiProviders.ts");

function harness({ enabled = true, spent = 0, directError = null, tokenError = null, tokenFinish = "stop", tokenChunks = null, customerKey = null, agentKey = null, plan = "Pro", flagError = false } = {}) {
  const env = { AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, ANTHROPIC_MONTHLY_CREDIT_USD: process.env.ANTHROPIC_MONTHLY_CREDIT_USD };
  process.env.AI_GATEWAY_API_KEY = SHARED_KEY;
  process.env.ANTHROPIC_API_KEY = DIRECT_KEY;
  process.env.ANTHROPIC_MONTHLY_CREDIT_USD = "200";
  const calls = [];
  const reports = [];
  const usage = [];
  const pending = [];
  const flagReads = [];
  const redis = new Map();
  const prisma = {
    aiUsage: { aggregate: async () => ({ _sum: { costUsd: spent } }) },
    team: { findUnique: async () => ({ id: "team-1", aiProviderSettings: {}, compedUntil: null, compedPlan: null }) },
    teamByokApiKey: {
      findFirst: async () => null,
      findUnique: async ({ where }) => {
        const provider = where.teamId_provider.provider;
        const ciphertext = provider === "managed_gateway" ? MANAGED_KEY : provider === "claude" ? customerKey : null;
        return ciphertext ? { id: provider, enabled: true, ciphertext } : null;
      },
    },
    agentByokApiKey: { findUnique: async ({ where }) => where.agentId_provider.provider === "claude" && agentKey ? { enabled: true, ciphertext: agentKey } : null },
  };
  const flags = { isFeatureEnabled: async (key, userId) => {
    flagReads.push({ key, userId });
    if (key === "htpr-9685-anthropic-credit-first") return true;
    if (key === "htpr-9732-token-pass-order") {
      if (flagError) throw new Error("flag storage unavailable");
      return enabled;
    }
    return false;
  } };
  const makeModel = (provider, apiKey) => (modelId) => {
    const invoke = (params, mode) => {
      const token = params.providerOptions?.gateway?.only?.includes("token-pass");
      const route = provider === "anthropic" ? "direct" : token ? "token-pass" : "paid";
      calls.push({ route, provider, apiKey, modelId, mode, params });
      const failure = route === "direct" ? directError : route === "token-pass" ? tokenError : null;
      const error = typeof failure === "function" ? failure(modelId) : failure;
      if (error) throw error;
      return {
        content: [{ type: "text", text: `ok:${route}` }],
        usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } },
        finishReason: { unified: token ? tokenFinish : "stop" },
      };
    };
    return {
      specificationVersion: "v4", provider, modelId, supportedUrls: {},
      doGenerate: async (params) => invoke(params, "generate"),
      doStream: async (params) => {
        const result = invoke(params, "stream");
        const chunks = calls.at(-1).route === "token-pass" && tokenChunks
          ? [...tokenChunks]
          : [{ type: "text-delta", id: "1", delta: result.content[0].text }, { type: "finish", usage: result.usage, finishReason: result.finishReason }];
        return { stream: new ReadableStream({ pull(controller) {
          const chunk = chunks.shift();
          if (chunk instanceof Error) controller.error(chunk);
          else if (chunk) controller.enqueue(chunk);
          else controller.close();
        } }) };
      },
    };
  };
  const client = (provider) => ({ apiKey }) => Object.assign(makeModel(provider, apiKey), { chat: makeModel(provider, apiKey) });
  const funding = loadModule("src/app/api/ai/_lib/aiFunding.ts", {
    "@ai-sdk/anthropic": { createAnthropic: client("anthropic") },
    "@ai-sdk/openai": { createOpenAI: client("openai") },
    "@openrouter/ai-sdk-provider": { createOpenRouter: client("openrouter") },
    ai: { ...ai, createGateway: client("gateway") },
    "@/lib/prisma": { default: prisma },
    "@/lib/redis": { getRedis: async () => ({
      get: async (key) => redis.get(key) ?? null,
      set: async (key, value, ...args) => {
        if (args.includes("NX") && redis.has(key)) return null;
        redis.set(key, value);
        return "OK";
      },
      incrby: async () => 1,
      expire: async () => 1,
    }) },
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
    "@/lib/flags": flags,
    "@/lib/aiProviders": providers,
  });
  const reportFundingIncident = funding.reportAiFundingIncident;
  funding.reportAiFundingIncident = (...args) => {
    const promise = reportFundingIncident(...args);
    pending.push(promise);
    return promise;
  };
  const modelProvider = loadModule("src/app/api/ai/_lib/modelProvider.ts", {
    ai,
    "@vercel/functions": { waitUntil: (promise) => pending.push(promise) },
    "@/lib/net/fetchWithoutBrotli": { fetchWithoutBrotli: async () => { throw new Error("no network"); } },
    "./aiUsage": { logAiUsage: async (row) => usage.push(row) },
    "@/lib/ai/prompts/registry": { identifyPrompt: () => ({}) },
    "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async () => {} },
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
    "@/app/api/ai/_lib/aiFunding": funding,
    "@/lib/flags": flags,
    "@/lib/aiProviders": providers,
    "@/lib/aiModelOptions": catalog,
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => true },
    "@/app/api/ai/_lib/sharedAllowance": {
      createSharedAllowanceMiddleware: () => ({ specificationVersion: "v4" }),
      gatewayCatalogModelSlug: (slug) => slug,
      modelPricing: async () => ({ inputUsdPerToken: 0.000001, outputUsdPerToken: 0.000005 }),
      modelCostUsd: (p, i, o) => i * p.inputUsdPerToken + o * p.outputUsdPerToken,
      sharedAiAllowanceErrorMessage: () => null,
      teamAllowanceSnapshot: async () => null,
    },
  });
  const byok = loadModule("src/app/api/ai/_lib/byokKeys.ts", {
    ai,
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": flags,
    "@/lib/crypto/byokCipher": { decryptByokSecret: (value) => value },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/app/api/ai/_lib/modelProvider": modelProvider,
    "@/app/api/ai/_lib/aiFunding": funding,
    "@/app/api/ai/_lib/planGate": { storePlanIdForProject: async () => plan },
    "@/app/api/ai/_lib/managedGatewayKeys": { MANAGED_TEAM_GATEWAY_PROVIDER: "managed_gateway" },
  });
  const tokenPass = loadModule("src/app/api/ai/_lib/tokenPassOrder.ts", {
    "@/app/api/ai/_lib/aiFunding": funding,
    "@/lib/flags": flags,
  });
  return {
    calls, reports, usage, funding, modelProvider, byok, tokenPass, flagReads,
    async model({ gateway = false, auto = true, agent = false, models = TOKEN_MODELS, credential: suppliedCredential } = {}) {
      const option = catalog.getAiModelOptionById("claude-sonnet-5-5");
      const credential = suppliedCredential ?? (gateway ? MANAGED_KEY : await byok.getByokOrTeamGatewayApiKeyForModelOption(option, [{ provider: "claude", enabled: true }], { trustedTeamId: "team-1", userId: 985, agentId: agent ? "agent-1" : null }));
      modelProvider.registerManagedGatewayKey(MANAGED_KEY);
      const model = modelProvider.resolveAiModel("claude", "claude-sonnet-5-5", credential, option);
      modelProvider.configureAiModelUsage(model, {
        userId: 985, teamId: "team-1", feature: "chat",
        ...(auto ? { autoTokenPassModels: models } : {}),
      });
      return model;
    },
    async flush() { await Promise.all(pending.splice(0)); },
    restore() {
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

const params = { prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }], providerOptions: { anthropic: { thinking: { type: "adaptive" } }, gateway: { tags: ["chat"], models: ["openai/gpt-6-luna"] } } };
const routes = (h) => h.calls.map((call) => call.route);

async function drain(result) {
  const chunks = [];
  for await (const chunk of result.stream) chunks.push(chunk);
  return chunks;
}

test("ticket flag is money-risk Owner + QA with concrete harm evidence", () => {
  const definition = loadModule("src/lib/flags/definitions/htpr-9732-token-pass-order.ts").default;
  assert.equal(definition.key, "htpr-9732-token-pass-order");
  assert.equal(definition.kind, "improvement");
  assert.equal(definition.defaultMode, "OWNER_AND_QA");
  assert.equal(definition.releaseRisk.highRisk, "money");
  assert.equal(definition.releaseRisk.harmEvidence.harm, "charge");
  assert.ok(definition.releaseRisk.harmEvidence.scenario.trim());
});

for (const gateway of [false, true]) {
  for (const mode of ["generate", "stream"]) {
    test(`Auto direct Anthropic success never spends Token Pass or paid gateway (${gateway ? "gateway" : "direct"} credential, ${mode})`, async () => {
      const h = harness();
      try {
        const model = await h.model({ gateway });
        if (mode === "generate") assert.equal((await model.doGenerate(params)).content[0].text, "ok:direct");
        else assert.equal((await drain(await model.doStream(params)))[0].delta, "ok:direct");
        assert.deepEqual(routes(h), ["direct"]);
        assert.equal(h.calls[0].apiKey, DIRECT_KEY);
      } finally { h.restore(); }
    });

    test(`Auto tries Token Pass after direct failure, without paid spend (${gateway ? "gateway" : "direct"} credential, ${mode})`, async () => {
      const h = harness({ directError: new Error("direct unavailable") });
      try {
        const model = await h.model({ gateway });
        if (mode === "generate") assert.equal((await model.doGenerate(params)).content[0].text, "ok:token-pass");
        else assert.equal((await drain(await model.doStream(params)))[0].delta, "ok:token-pass");
        assert.deepEqual(routes(h), ["direct", "token-pass"]);
        assert.equal(h.calls[1].modelId, TOKEN_MODELS[0]);
        assert.equal(h.calls[1].apiKey, MANAGED_KEY);
        assert.deepEqual(h.calls[1].params.providerOptions, { gateway: { tags: ["chat"], only: ["token-pass"] } });
        await h.flush();
        assert.equal(h.usage.at(-1).model, TOKEN_MODELS[0]);
        assert.equal(h.usage.at(-1).provider, "gateway");
        assert.equal(h.reports.some((report) => report.extra.cause === "token_pass_unavailable"), false);
      } finally { h.restore(); }
    });

    test(`Auto tries direct, both Token Pass models, then reports paid gateway loudly (${gateway ? "gateway" : "direct"} credential, ${mode})`, async (t) => {
      const h = harness({ directError: new Error("direct unavailable"), tokenError: new Error("Token Pass unavailable") });
      const logs = [];
      t.mock.method(console, "error", (...args) => logs.push(args));
      try {
        const model = await h.model({ gateway });
        if (mode === "generate") assert.equal((await model.doGenerate(params)).content[0].text, "ok:paid");
        else assert.equal((await drain(await model.doStream(params)))[0].delta, "ok:paid");
        assert.deepEqual(routes(h), ["direct", "token-pass", "token-pass", "paid"]);
        assert.deepEqual(h.calls.slice(1, 3).map((call) => call.modelId), TOKEN_MODELS);
        assert.equal(h.calls[3].apiKey, MANAGED_KEY);
        assert.deepEqual(h.calls[3].params.providerOptions, params.providerOptions);
        await h.flush();
        const report = h.reports.find((item) => item.extra.cause === "token_pass_unavailable");
        assert.equal(report.urgent, true);
        assert.match(report.title, /paid Vercel Gateway/);
        assert.equal(report.extra.anthropicSpentUsd, 0);
        assert.equal(report.extra.anthropicLimitUsd, 200);
        assert.equal(report.extra.teamId, "team-1");
        assert.match(report.fingerprintKey, /^ai-funding:managed:gateway:token_pass_unavailable:/);
        assert.ok(logs.some(([message, data]) => message.includes("paid Vercel Gateway") && data.cause === "token_pass_unavailable"));
        assert.equal(h.usage.at(-1).model, "claude-sonnet-5-5");
      } finally { h.restore(); }
    });
  }
}

for (const mode of ["generate", "stream"]) {
  test(`exhausted Anthropic credit skips direct and tries Token Pass before paid (${mode})`, async () => {
    const h = harness({ spent: 200 });
    try {
      const model = await h.model();
      if (mode === "generate") await model.doGenerate(params);
      else await drain(await model.doStream(params));
      assert.deepEqual(routes(h), ["token-pass"]);
    } finally { h.restore(); }
  });
}

for (const auto of [true, false]) {
  for (const agent of [true, false]) {
    test(`${agent ? "agent" : "customer BYOK"} key bypasses Hypertask funding order (${auto ? "Auto" : "explicit"})`, async () => {
      const h = harness({ customerKey: CUSTOMER_KEY, agentKey: AGENT_KEY });
      try {
        const model = await h.model({ auto, agent });
        assert.equal((await model.doGenerate(params)).content[0].text, "ok:direct");
        assert.equal(h.calls.length, 1);
        assert.equal(h.calls[0].apiKey, agent ? AGENT_KEY : CUSTOMER_KEY);
        assert.equal(h.reports.length, 0);
        assert.equal(h.flagReads.some(({ key }) => key === "htpr-9732-token-pass-order"), false);
      } finally { h.restore(); }
    });
  }
}

for (const settings of [{ enabled: false }, { flagError: true }]) {
  for (const mode of ["generate", "stream"]) {
    test(`flag ${settings.flagError ? "read failure" : "Off"} preserves direct-to-paid fallback (${mode})`, async () => {
      const h = harness({ ...settings, directError: new Error("direct unavailable") });
      try {
        const model = await h.model();
        if (mode === "generate") assert.equal((await model.doGenerate(params)).content[0].text, "ok:paid");
        else assert.equal((await drain(await model.doStream(params)))[0].delta, "ok:paid");
        assert.deepEqual(routes(h), ["direct", "paid"]);
        assert.deepEqual(h.calls[1].params.providerOptions, params.providerOptions);
        assert.equal(h.reports.some((report) => report.extra.cause === "token_pass_unavailable"), false);
      } finally { h.restore(); }
    });
  }
}

test("explicit Hypertask model remains direct-to-paid even with the flag On", async () => {
  const h = harness({ directError: new Error("direct unavailable") });
  try {
    const model = await h.model({ auto: false });
    await model.doGenerate(params);
    assert.deepEqual(routes(h), ["direct", "paid"]);
  } finally { h.restore(); }
});

test("Token Pass respects team-disabled providers", () => {
  const h = harness();
  try {
    assert.deepEqual(h.tokenPass.tokenPassModelsForSettings({ providers: { deepseek: true, zhipu: true } }), TOKEN_MODELS);
    assert.deepEqual(h.tokenPass.tokenPassModelsForSettings({}), []);
    assert.deepEqual(h.tokenPass.tokenPassModelsForSettings({ providers: { deepseek: true, zhipu: false } }), [TOKEN_MODELS[0]]);
    assert.deepEqual(h.tokenPass.tokenPassModelsForSettings({ providers: { deepseek: false, zhipu: false } }), []);
  } finally { h.restore(); }
});

for (const tokenChunks of [[{ type: "error", error: new Error("Token Pass unavailable") }], [new Error("transport failed")], [{ type: "finish", finishReason: { unified: "error" }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 0 } } }]]) {
  test("Token Pass pre-output stream failure falls through to paid gateway", async (t) => {
    t.mock.method(console, "error", () => {});
    const h = harness({ spent: 200, tokenChunks });
    try {
      const model = await h.model();
      assert.equal((await drain(await model.doStream(params)))[0].delta, "ok:paid");
      assert.deepEqual(routes(h), ["token-pass", "token-pass", "paid"]);
    } finally { h.restore(); }
  });
}

test("Token Pass stream never replays a request after visible output", async () => {
  const h = harness({ spent: 200, tokenChunks: [{ type: "text-delta", id: "1", delta: "partial" }, { type: "error", error: new Error("late failure") }] });
  try {
    const model = await h.model();
    const chunks = await drain(await model.doStream(params));
    assert.equal(chunks[0].delta, "partial");
    assert.equal(chunks[1].type, "error");
    assert.deepEqual(routes(h), ["token-pass"]);
  } finally { h.restore(); }
});

for (const mode of ["generate", "stream"]) {
  test(`GLM Token Pass succeeds after DeepSeek Token Pass fails (${mode})`, async () => {
    const h = harness({ spent: 200, tokenError: (modelId) => modelId === TOKEN_MODELS[0] ? new Error("DeepSeek unavailable") : null });
    try {
      const model = await h.model();
      if (mode === "generate") await model.doGenerate(params);
      else await drain(await model.doStream(params));
      assert.deepEqual(routes(h), ["token-pass", "token-pass"]);
      assert.equal(h.calls[1].modelId, TOKEN_MODELS[1]);
      assert.deepEqual(h.calls[1].params.providerOptions.gateway.only, ["token-pass"]);
    } finally { h.restore(); }
  });
}

test("Token Pass failed-finish generation reaches paid gateway", async (t) => {
  t.mock.method(console, "error", () => {});
  const h = harness({ spent: 200, tokenFinish: "error" });
  try {
    const model = await h.model();
    assert.equal((await model.doGenerate(params)).content[0].text, "ok:paid");
    assert.deepEqual(routes(h), ["token-pass", "token-pass", "paid"]);
  } finally { h.restore(); }
});

test("no team-enabled Token Pass models skips those providers and reports paid fallback", async (t) => {
  t.mock.method(console, "error", () => {});
  const h = harness({ spent: 200 });
  try {
    const model = await h.model({ models: [] });
    assert.equal((await model.doGenerate(params)).content[0].text, "ok:paid");
    assert.deepEqual(routes(h), ["paid"]);
    await h.flush();
    assert.equal(h.reports.some((report) => report.urgent && report.extra.cause === "token_pass_unavailable"), true);
  } finally { h.restore(); }
});

test("direct recovery clears Token Pass model attribution on a reused model", async () => {
  let failed = false;
  const h = harness({ directError: () => {
    if (failed) return null;
    failed = true;
    return new Error("temporary direct failure");
  } });
  try {
    const model = await h.model();
    await model.doGenerate(params);
    await h.flush();
    assert.equal(h.usage.at(-1).model, TOKEN_MODELS[0]);
    await model.doGenerate(params);
    await h.flush();
    assert.equal(h.usage.at(-1).model, "claude-sonnet-5-5");
    assert.equal(h.usage.at(-1).provider, "platform:anthropic");
    assert.deepEqual(routes(h), ["direct", "token-pass", "direct"]);
  } finally { h.restore(); }
});

test("customer gateway key bypasses direct Anthropic and Token Pass", async () => {
  const h = harness();
  try {
    const model = await h.model({ credential: "vck_fixture_customer_gateway" });
    await model.doGenerate(params);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].provider, "gateway");
    assert.equal(h.calls[0].apiKey, "vck_fixture_customer_gateway");
    assert.deepEqual(h.calls[0].params.providerOptions, params.providerOptions);
    assert.equal(h.reports.length, 0);
    assert.equal(h.flagReads.some(({ key }) => key === "htpr-9732-token-pass-order"), false);
  } finally { h.restore(); }
});

test("paid fallback alerts dedupe per day while every fallback is logged", async (t) => {
  const logs = [];
  t.mock.method(console, "error", (...args) => logs.push(args));
  const h = harness({ spent: 200, tokenError: new Error("Token Pass unavailable") });
  try {
    const model = await h.model();
    await model.doGenerate(params);
    await model.doGenerate(params);
    await h.flush();
    assert.equal(logs.length, 2);
    assert.equal(h.reports.filter((report) => report.extra.cause === "token_pass_unavailable").length, 1);
  } finally { h.restore(); }
});
