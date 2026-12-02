const assert = require("node:assert/strict");
const test = require("node:test");
const ai = require("ai");
const { loadModule } = require("./helpers/loadModule.cjs");
const TOKEN_MODELS = ["deepseek/deepseek-v4.1-flash", "zai/glm-5.3-flash"];
const SHARED_KEY = "vck_fixture_shared_gateway", MANAGED_KEY = "vck_fixture_managed_gateway";
const DIRECT_KEY = "sk-ant-platform-fixture", CUSTOMER_KEY = "sk-ant-customer-fixture", AGENT_KEY = "sk-ant-agent-fixture";
const catalog = loadModule("src/lib/aiModelOptions.ts");
const providers = loadModule("src/lib/aiProviders.ts");
const params = { prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }], providerOptions: { anthropic: { thinking: { type: "adaptive" } }, gateway: { tags: ["chat"], models: ["openai/gpt-6-luna"] } } };
function harness(t, options) {
  const env = { AI_GATEWAY_API_KEY: SHARED_KEY, ANTHROPIC_API_KEY: DIRECT_KEY, ANTHROPIC_MONTHLY_CREDIT_USD: "200" };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const calls = [], reports = [], usage = [], pending = [], flagReads = [], logs = [], redis = new Map();
  t.mock.method(console, "error", (...args) => logs.push(args));
  const flags = { isFeatureEnabled: async (key) => {
    flagReads.push(key);
    if (key === "htpr-9685-anthropic-credit-first") return true;
    if (key !== "htpr-9732-token-pass-order") return false;
    if (options.flagError) throw new Error("flag storage unavailable");
    return options.enabled !== false;
  } };
  const prisma = {
    aiUsage: { aggregate: async () => ({ _sum: { costUsd: options.spent ?? 0 } }) },
    team: { findUnique: async () => ({ id: "team-1", aiProviderSettings: {}, compedUntil: null, compedPlan: null }) },
    teamByokApiKey: { findFirst: async () => null, findUnique: async ({ where }) => {
      const provider = where.teamId_provider.provider;
      const ciphertext = provider === "managed_gateway" ? MANAGED_KEY : provider === "claude" && options.customer ? CUSTOMER_KEY : null;
      return ciphertext ? { id: provider, enabled: true, ciphertext } : null;
    } },
    agentByokApiKey: { findUnique: async ({ where }) => where.agentId_provider.provider === "claude" && options.agent ? { enabled: true, ciphertext: AGENT_KEY } : null },
  };
  const client = (provider) => ({ apiKey }) => {
    const model = (modelId) => {
      const generate = (input, mode) => {
        const route = provider === "anthropic" ? "direct" : input.providerOptions?.gateway?.only?.includes("token-pass") ? "token-pass" : "paid";
        calls.push({ route, apiKey, modelId, input, mode });
        const error = route === "direct" ? options.directError : route === "token-pass" ? options.tokenError : null;
        if (typeof error === "function" ? error(modelId) : error) throw new Error("provider unavailable");
        return { content: [{ type: "text", text: `ok:${route}` }], usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } }, finishReason: { unified: route === "token-pass" && options.tokenFinish ? "error" : "stop" } };
      };
      return { specificationVersion: "v4", provider, modelId, supportedUrls: {},
        doGenerate: async (input) => generate(input, "generate"),
        doStream: async (input) => {
          const result = generate(input, "stream");
          const chunks = calls.at(-1).route === "token-pass" && options.tokenChunks ? [...options.tokenChunks] : [...(result.finishReason.unified === "error" ? [] : [{ type: "text-delta", id: "1", delta: result.content[0].text }]), { type: "finish", usage: result.usage, finishReason: result.finishReason }];
          return { stream: new ReadableStream({ pull(controller) {
            const chunk = chunks.shift();
            if (chunk instanceof Error) controller.error(chunk);
            else if (chunk) controller.enqueue(chunk);
            else controller.close();
          } }) };
        },
      };
    };
    return Object.assign(model, { chat: model });
  };
  const funding = loadModule("src/app/api/ai/_lib/aiFunding.ts", {
    "@ai-sdk/anthropic": { createAnthropic: client("anthropic") }, "@ai-sdk/openai": { createOpenAI: client("openai") },
    "@openrouter/ai-sdk-provider": { createOpenRouter: client("openrouter") }, ai: { ...ai, createGateway: client("gateway") },
    "@/lib/prisma": { default: prisma }, "@/lib/flags": flags, "@/lib/aiProviders": providers,
    "@/lib/redis": { getRedis: async () => ({ get: async (key) => redis.get(key) ?? null, set: async (key, value, ...args) => {
      if (args.includes("NX") && redis.has(key)) return null;
      redis.set(key, value); return "OK";
    }, incrby: async () => 1, expire: async () => 1 }) },
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
  });
  const reportIncident = funding.reportAiFundingIncident;
  funding.reportAiFundingIncident = (...args) => { const promise = reportIncident(...args); pending.push(promise); return promise; };
  const modelProvider = loadModule("src/app/api/ai/_lib/modelProvider.ts", {
    ai, "@vercel/functions": { waitUntil: (promise) => pending.push(promise) },
    "@/lib/net/fetchWithoutBrotli": { fetchWithoutBrotli: async () => { throw new Error("no network"); } },
    "./aiUsage": { logAiUsage: async (row) => usage.push(row) }, "@/lib/ai/prompts/registry": { identifyPrompt: () => ({}) },
    "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async () => {} },
    "@/lib/errors/reportError": { reportError: async (report) => reports.push(report) },
    "@/app/api/ai/_lib/aiFunding": funding, "@/lib/flags": flags, "@/lib/aiProviders": providers, "@/lib/aiModelOptions": catalog,
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => true },
    "@/app/api/ai/_lib/sharedAllowance": { createSharedAllowanceMiddleware: () => ({ specificationVersion: "v4" }), gatewayCatalogModelSlug: (slug) => slug,
      modelPricing: async () => ({ inputUsdPerToken: 0.000001, outputUsdPerToken: 0.000005 }), modelCostUsd: (p, i, o) => i * p.inputUsdPerToken + o * p.outputUsdPerToken,
      sharedAiAllowanceErrorMessage: () => null, teamAllowanceSnapshot: async () => null },
  });
  const byok = loadModule("src/app/api/ai/_lib/byokKeys.ts", {
    ai, "@/lib/prisma": { default: prisma }, "@/lib/flags": flags, "@/lib/crypto/byokCipher": { decryptByokSecret: (value) => value },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) }, "@/app/api/ai/_lib/modelProvider": modelProvider,
    "@/app/api/ai/_lib/aiFunding": funding, "@/app/api/ai/_lib/planGate": { storePlanIdForProject: async () => "Pro" },
    "@/app/api/ai/_lib/managedGatewayKeys": { MANAGED_TEAM_GATEWAY_PROVIDER: "managed_gateway" },
  });
  return { calls, reports, usage, flagReads, logs, flush: async () => Promise.all(pending.splice(0)),
    async model(gateway) {
      const option = catalog.getAiModelOptionById("claude-sonnet-5-5-instant");
      const credential = options.credential ?? (gateway ? MANAGED_KEY : await byok.getByokOrTeamGatewayApiKeyForModelOption(option, [{ provider: "claude", enabled: true }], { trustedTeamId: "team-1", userId: 985, agentId: options.agent ? "agent-1" : null }));
      modelProvider.registerManagedGatewayKey(MANAGED_KEY);
      const model = modelProvider.resolveAiModel("claude", "claude-sonnet-5-5", credential, option);
      modelProvider.configureAiModelUsage(model, { userId: 985, teamId: "team-1", feature: "chat", ...(options.auto === false ? {} : { autoTokenPassModels: options.models ?? TOKEN_MODELS }) });
      return model;
    },
  };
}
async function invoke(model, mode) {
  if (mode === "generate") return (await model.doGenerate(params)).content[0].text;
  const chunks = [];
  for await (const chunk of (await model.doStream(params)).stream) chunks.push(chunk);
  return chunks[0]?.delta;
}
const scenarios = [
  ["direct success", {}, ["direct"]],
  ["direct failure", { directError: true }, ["direct", "token-pass"]],
  ["all routes", { directError: true, tokenError: true }, ["direct", "token-pass", "token-pass", "paid"]],
  ["credit exhausted", { spent: 200 }, ["token-pass"]],
  ["DeepSeek failure", { spent: 200, tokenError: (id) => id === TOKEN_MODELS[0] }, ["token-pass", "token-pass"]],
  ["failed finish", { spent: 200, tokenFinish: true }, ["token-pass", "token-pass", "paid"]],
  ["no enabled providers", { spent: 200, models: [] }, ["paid"]],
  ["flag Off", { enabled: false, directError: true }, ["direct", "paid"]],
  ["flag unavailable", { flagError: true, directError: true }, ["direct", "paid"]],
  ["explicit model", { auto: false, directError: true }, ["direct", "paid"]],
];
for (const gateway of [false, true]) for (const mode of ["generate", "stream"]) for (const [name, options, expected] of scenarios) {
  test(`${name}, gateway credential=${gateway}, ${mode}`, async (t) => {
    const h = harness(t, options), model = await h.model(gateway);
    assert.equal(await invoke(model, mode), `ok:${expected.at(-1)}`);
    assert.deepEqual(h.calls.map((call) => call.route), expected);
    const expectedProviderOptions = { ...params.providerOptions, anthropic: { ...params.providerOptions.anthropic, effort: "low" } };
    for (const call of h.calls) {
      assert.equal(call.apiKey, call.route === "direct" ? DIRECT_KEY : MANAGED_KEY);
      assert.deepEqual(call.input.providerOptions, call.route === "token-pass" ? { gateway: { tags: ["chat"], only: ["token-pass"] } } : expectedProviderOptions);
    }
    assert.deepEqual(h.calls.filter((call) => call.route === "token-pass").map((call) => call.modelId), TOKEN_MODELS.slice(0, expected.filter((route) => route === "token-pass").length));
    await h.flush();
    const paidFallback = expected.includes("paid") && options.enabled !== false && !options.flagError && options.auto !== false;
    const alerts = h.reports.filter((report) => report.extra.cause === "token_pass_unavailable");
    assert.equal(alerts.length, paidFallback ? 1 : 0);
    assert.equal(h.logs.filter(([message]) => message.includes("paid Vercel Gateway")).length, paidFallback ? 1 : 0);
    if (paidFallback) {
      assert.equal(alerts[0].urgent, true);
      assert.match(alerts[0].title, /paid Vercel Gateway/);
      assert.equal(alerts[0].extra.teamId, "team-1");
      assert.equal(alerts[0].extra.anthropicSpentUsd, options.spent ?? 0);
      assert.equal(alerts[0].extra.anthropicLimitUsd, 200);
      assert.match(alerts[0].fingerprintKey, /^ai-funding:managed:gateway:token_pass_unavailable:/);
      await invoke(model, mode); await h.flush();
      assert.equal(h.reports.filter((report) => report.extra.cause === "token_pass_unavailable").length, 1);
      assert.equal(h.logs.filter(([message]) => message.includes("paid Vercel Gateway")).length, 2);
    }
    assert.equal(h.usage.at(-1).model, expected.at(-1) === "token-pass" ? h.calls.at(-1).modelId : model.modelId);
    assert.equal(h.usage.at(-1).provider, expected.at(-1) === "direct" ? "platform:anthropic" : "gateway");
  });
}
for (const auto of [true, false]) for (const mode of ["generate", "stream"]) for (const agent of [false, true, "gateway"]) {
  test(`key isolation, agent=${agent}, auto=${auto}, ${mode}`, async (t) => {
    const credential = agent === "gateway" ? "vck_fixture_customer_gateway" : undefined;
    const h = harness(t, { customer: true, agent: agent === true, auto, credential });
    assert.equal(await invoke(await h.model(false), mode), credential ? "ok:paid" : "ok:direct"); await h.flush();
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].apiKey, credential ?? (agent ? AGENT_KEY : CUSTOMER_KEY));
    const expectedProviderOptions = { ...params.providerOptions, anthropic: { ...params.providerOptions.anthropic, effort: "low" } };
    assert.deepEqual(h.calls[0].input.providerOptions, expectedProviderOptions);
    assert.equal(h.flagReads.includes("htpr-9732-token-pass-order"), false);
    assert.equal(h.reports.length, 0);
  });
}
for (const failure of [{ type: "error", error: new Error("provider failed") }, new Error("transport failed"), { type: "finish", finishReason: { unified: "error" } }]) {
  test("pre-output stream failure falls through; visible output never replays", async (t) => {
    const options = { spent: 200, tokenChunks: [failure] }, h = harness(t, options), model = await h.model(false);
    assert.equal(await invoke(model, "stream"), "ok:paid");
    assert.deepEqual(h.calls.map((call) => call.route), ["token-pass", "token-pass", "paid"]);
    options.tokenChunks = [{ type: "text-delta", id: "1", delta: "partial" }, { type: "error", error: new Error("late failure") }];
    const chunks = [];
    for await (const chunk of (await model.doStream(params)).stream) chunks.push(chunk);
    assert.deepEqual(chunks.map((chunk) => chunk.type), ["text-delta", "error"]);
    assert.equal(chunks[0].delta, "partial");
    assert.equal(h.calls.length, 4);
    await h.flush();
  });
}
test("direct recovery clears fallback attribution; disabled team providers stay excluded", async (t) => {
  let failed = false;
  const h = harness(t, { directError: () => { const first = !failed; failed = true; return first; } }), model = await h.model(false);
  assert.equal(await invoke(model, "generate"), "ok:token-pass"); await h.flush();
  assert.equal(h.usage.at(-1).model, TOKEN_MODELS[0]);
  assert.equal(await invoke(model, "generate"), "ok:direct"); await h.flush();
  assert.equal(h.usage.at(-1).model, "claude-sonnet-5-5");
  const { tokenPassModelsForSettings } = loadModule("src/app/api/ai/_lib/tokenPassOrder.ts");
  for (const [settings, models] of [[{}, []], [{ providers: { deepseek: true, zhipu: true } }, TOKEN_MODELS], [{ providers: { deepseek: true, zhipu: false } }, [TOKEN_MODELS[0]]], [{ providers: { deepseek: false, zhipu: false } }, []]]) assert.deepEqual(tokenPassModelsForSettings(settings), models);
  const flag = loadModule("src/lib/flags/definitions/htpr-9732-token-pass-order.ts").default;
  assert.deepEqual([flag.key, flag.kind, flag.defaultMode, flag.releaseRisk.highRisk, flag.releaseRisk.harmEvidence.harm], ["htpr-9732-token-pass-order", "improvement", "OWNER_AND_QA", "money", "charge"]);
  assert.ok(flag.releaseRisk.harmEvidence.scenario.trim());
});
