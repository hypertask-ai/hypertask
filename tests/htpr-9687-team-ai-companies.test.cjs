const test = require("node:test");
const assert = require("node:assert/strict");
const ai = require("ai");
const { loadModule } = require("./helpers/loadModule.cjs");

const catalog = loadModule("src/lib/aiModelOptions.ts");
const optionFor = (modelKey) => catalog.aiModelOptions.find((option) => option.modelKey === modelKey);

const GDPR_TEAM = "team-gdpr";
const NO_OPENAI_TEAM = "team-no-openai";
const BROKEN_TEAM = "team-db-down";
const GDPR_PROJECT = 4242;

const TEAM_SETTINGS = {
  [GDPR_TEAM]: {
    gdprSafeMode: true,
    providers: { deepseek: true, moonshot: true, zhipu: true, alibaba: true, openrouter: true },
  },
  [NO_OPENAI_TEAM]: { providers: { openai: false } },
};

function harness() {
  const calls = [];
  const lookups = [];
  const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };
  const client = (vendor) => (config = {}) => {
    const model = (modelId) => ({
      specificationVersion: "v4", provider: vendor, modelId, supportedUrls: {},
      doGenerate: async () => {
        calls.push({ vendor, modelId, baseURL: config.baseURL, mode: "generate" });
        return { content: [{ type: "text", text: "ok" }], usage, finishReason: { unified: "stop", raw: "stop" }, warnings: [] };
      },
      doStream: async () => {
        calls.push({ vendor, modelId, baseURL: config.baseURL, mode: "stream" });
        return { stream: new ReadableStream({ start(controller) {
          controller.enqueue({ type: "finish", usage, finishReason: { unified: "stop", raw: "stop" } });
          controller.close();
        } }) };
      },
    });
    return Object.assign(model, { chat: model, imageModel: model });
  };
  const prisma = {
    team: {
      findUnique: async ({ where }) => {
        lookups.push(where);
        if (where.id === BROKEN_TEAM) throw new Error("database unavailable");
        return where.id in TEAM_SETTINGS ? { aiProviderSettings: TEAM_SETTINGS[where.id] } : null;
      },
    },
    project: {
      findUnique: async ({ where }) => {
        lookups.push(where);
        return where.id === GDPR_PROJECT ? { team: { aiProviderSettings: TEAM_SETTINGS[GDPR_TEAM] } } : null;
      },
    },
  };
  const modelProvider = loadModule("src/app/api/ai/_lib/modelProvider.ts", {
    ai: { ...ai, createGateway: client("gateway") },
    "@ai-sdk/anthropic": { createAnthropic: client("anthropic") },
    "@ai-sdk/openai": { createOpenAI: client("openai") },
    "@openrouter/ai-sdk-provider": { createOpenRouter: client("openrouter") },
    "@vercel/functions": { waitUntil: () => {} },
    "@/lib/net/fetchWithoutBrotli": { fetchWithoutBrotli: async () => { throw new Error("no network"); } },
    "./aiUsage": { logAiUsage: async () => {} },
    "@/lib/ai/prompts/registry": { identifyPrompt: () => ({}) },
    "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async () => {} },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/lib/flags": { isFeatureEnabled: async () => false },
    "@/lib/prisma": { default: prisma },
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => true },
    "@/app/api/ai/_lib/sharedAllowance": {
      createSharedAllowanceMiddleware: () => ({ specificationVersion: "v4" }),
      gatewayCatalogModelSlug: (slug) => slug,
      modelPricing: async () => null,
      modelCostUsd: () => 0,
      sharedAiAllowanceErrorMessage: () => null,
      teamAllowanceSnapshot: async () => null,
    },
  });
  return { modelProvider, calls, lookups };
}

const params = { prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }] };

async function drain(result) {
  const reader = result.stream.getReader();
  while (!(await reader.read()).done);
}

function chinaHostedRoutes(api) {
  const baseten = optionFor("deepseek-v4.1-flash");
  const flashFast = optionFor("deepseek-v4.1-flash-fast");
  return [
    ["gateway DeepSeek", () => api.resolveGatewayModel("deepseek/deepseek-v4.1-flash-1017", "vck_customer")],
    ["gateway Kimi", () => api.resolveGatewayModel("moonshotai/kimi-k2.5", "vck_customer")],
    ["gateway GLM", () => api.resolveGatewayModel("zai/glm-5.3-flash", "vck_customer")],
    ["gateway Qwen", () => api.resolveGatewayModel("alibaba/qwen3.8-max", "vck_customer")],
    ["DeepSeek Flash Fast", () => api.resolveAiModel("gateway", flashFast.model, "vck_customer", flashFast)],
    ["direct DeepSeek key", () => api.resolveAiModel("gateway", baseten.model, "sk-deepseek", baseten)],
    ["Baseten DeepSeek", () => api.resolveAiModel("gateway", baseten.model, { kind: "baseten", apiKey: "bt-key", modelKey: baseten.modelKey }, baseten)],
    ["DeepSeek through OpenRouter", () => api.resolveAiModel("openrouter", "deepseek/deepseek-v4.1-flash", "sk-or")],
  ];
}

test("GDPR safe mode stops every China-hosted route before any provider is called", async () => {
  const h = harness();
  for (const [label, resolve] of chinaHostedRoutes(h.modelProvider)) {
    const generated = resolve();
    h.modelProvider.providerOptionsForAiModel(generated, "summary", { teamId: GDPR_TEAM, userId: 7 });
    await assert.rejects(generated.doGenerate(params), { name: "AiProviderNotAllowedError" }, `${label} generate`);

    const streamed = resolve();
    h.modelProvider.configureAiModelUsage(streamed, { teamId: GDPR_TEAM, feature: "chat" });
    await assert.rejects(streamed.doStream(params), { name: "AiProviderNotAllowedError" }, `${label} stream`);
  }
  assert.deepEqual(h.calls, [], "no China-hosted provider may receive the request");
});

test("a background call that only knows the board resolves the team and is refused", async () => {
  const h = harness();
  const model = h.modelProvider.resolveGatewayModel("deepseek/deepseek-v4.1-flash-1017", "vck_customer");
  h.modelProvider.configureAiModelUsage(model, { projectId: GDPR_PROJECT, feature: "summary" });
  await assert.rejects(model.doGenerate(params), { name: "AiProviderNotAllowedError" });
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.lookups, [{ id: GDPR_PROJECT }]);
});

test("GDPR safe mode still lets allowed companies answer", async () => {
  const h = harness();
  const model = h.modelProvider.resolveGatewayModel("openai/gpt-6-luna", "vck_customer");
  h.modelProvider.configureAiModelUsage(model, { teamId: GDPR_TEAM });
  const result = await model.doGenerate(params);
  assert.equal(result.content[0].text, "ok");
  assert.deepEqual(h.calls.map(({ vendor, modelId }) => `${vendor}:${modelId}`), ["gateway:openai/gpt-6-luna"]);
});

test("a company the team switched off is refused on direct, gateway and title-style calls", async () => {
  const h = harness();
  const routes = [
    () => h.modelProvider.resolveAiModel("openai", "gpt-6-luna", "sk-openai"),
    () => h.modelProvider.resolveAiModel("openai", "gpt-6-luna", "vck_customer"),
    () => h.modelProvider.resolveGatewayModel("openai/gpt-6-luna", "vck_customer"),
    () => h.modelProvider.resolveAiModel("gateway", "openai/gpt-6-luna", "vck_customer", optionFor("gpt-6-luna")),
  ];
  for (const resolve of routes) {
    const model = resolve();
    h.modelProvider.configureAiModelUsage(model, { teamId: NO_OPENAI_TEAM });
    await assert.rejects(model.doGenerate(params), { name: "AiProviderNotAllowedError", message: /OpenAI/ });
  }
  assert.deepEqual(h.calls, []);

  const claude = h.modelProvider.resolveAiModel("claude", "claude-haiku-5-5", "sk-ant");
  h.modelProvider.configureAiModelUsage(claude, { teamId: NO_OPENAI_TEAM });
  await drain(await claude.doStream(params));
  assert.deepEqual(h.calls.map(({ vendor }) => vendor), ["anthropic"]);
});

test("a failed settings lookup refuses China-hosted models and keeps other companies working", async () => {
  const h = harness();
  const deepseek = h.modelProvider.resolveGatewayModel("deepseek/deepseek-v4.1-flash-1017", "vck_customer");
  h.modelProvider.configureAiModelUsage(deepseek, { teamId: BROKEN_TEAM });
  await assert.rejects(deepseek.doGenerate(params), { name: "AiProviderNotAllowedError" });

  const openai = h.modelProvider.resolveGatewayModel("openai/gpt-6-luna", "vck_customer");
  h.modelProvider.configureAiModelUsage(openai, { teamId: BROKEN_TEAM });
  await openai.doGenerate(params);
  assert.deepEqual(h.calls.map(({ modelId }) => modelId), ["openai/gpt-6-luna"]);
});

test("calls without a team, such as the public demo, are not gated by team settings", async () => {
  const h = harness();
  const model = h.modelProvider.resolveGatewayModel("deepseek/deepseek-v4.1-flash-1017", "vck_customer");
  await model.doGenerate(params);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.lookups, []);
});

test("model ids map to the company that serves them", () => {
  const { aiProviderForModelId } = loadModule("src/lib/aiProviders.ts");
  const expected = {
    "deepseek/deepseek-v4.1-flash-1017": "deepseek",
    "deepseek-ai/DeepSeek-V4.1-Flash-1017": "deepseek",
    "moonshotai/kimi-k2.5": "moonshot",
    "zai/glm-5.3-flash": "zhipu",
    "zai-org/GLM-5.3-Flash": "zhipu",
    "alibaba/qwen3.8-max": "alibaba",
    "anthropic/claude-haiku-5.5": "anthropic",
    "claude-haiku-5-5": "anthropic",
    "openai/gpt-6-luna": "openai",
    "gpt-6-luna": "openai",
    "google/gemini-3.5-flash-lite": "google",
    "typesafe/jev-1.14": undefined,
  };
  for (const [modelId, provider] of Object.entries(expected)) {
    assert.equal(aiProviderForModelId(modelId), provider, modelId);
  }
});
