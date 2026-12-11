const test = require("node:test");
const assert = require("node:assert/strict");
const { wrapLanguageModel } = require("ai");
const { createAiFundingStub } = require("./helpers/ai-funding-stub.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const load = (file) => loadModule(file);
const registry = load("src/lib/ai/prompts/registry.ts");
const { modelCostUsd, sharedAiAllowanceErrorMessage } = load("src/app/api/ai/_lib/sharedAllowance.ts");
const providers = load("src/lib/aiProviders.ts");
const customEndpoint = load("src/lib/ai/customEndpoint.ts");
const usageClassification = load("src/lib/aiUsageClassification.ts");
const { isHaiku55Model, isHaiku45Model, resolveHaikuModelId } = load("src/lib/aiModelOptions.ts");

const platformCredential = {
  kind: "platform-anthropic",
  apiKey: "sk-ant-platform-fixture",
  fallbackGatewayApiKey: "vck_managed_fixture",
  gatewayFundingSource: "managed",
};
const tags = { teamId: "team-10137", projectId: 15, userId: 985 };
const expectedTags = ["chat", "team:team-10137", "board:15", "user:985"];

function harness() {
  const fixture = (provider) => (modelId) => ({
    specificationVersion: "v4",
    provider,
    modelId,
    supportedUrls: {},
    doGenerate: async () => ({
      content: [{ type: "text", text: "Fixture title" }],
      usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
      finishReason: { unified: "stop", raw: "stop" },
    }),
    doStream: async () => ({
      stream: new ReadableStream({ start(controller) { controller.close(); } }),
    }),
  });
  const stubs = {
    "@/lib/net/fetchWithoutBrotli": { fetchWithoutBrotli: async () => { throw new Error("Unexpected network request"); } },
    "@vercel/functions": { waitUntil: () => {} },
    "./aiUsage": { logAiUsage: async () => {} },
    "@/lib/ai/prompts/registry": registry,
    "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async () => {} },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@ai-sdk/anthropic": { createAnthropic: () => fixture("anthropic.messages") },
    "@ai-sdk/openai": { createOpenAI: () => Object.assign(fixture("openai"), { chat: fixture("openai") }) },
    "@openrouter/ai-sdk-provider": { createOpenRouter: () => fixture("openrouter") },
    ai: { ...require("ai"), createGateway: () => fixture("gateway") },
    "@/app/api/ai/_lib/sharedAllowance": {
      sharedAiAllowanceErrorMessage,
      teamAllowanceSnapshot: async () => null,
      modelCostUsd,
      gatewayCatalogModelSlug: (id) => id,
      createSharedAllowanceMiddleware: () => ({ specificationVersion: "v4" }),
      modelPricing: async () => ({ inputUsdPerToken: 0.000003, outputUsdPerToken: 0.000015 }),
    },
    "@/lib/aiModelOptions": { getAiModelDefinition: () => undefined, isHaiku55Model, isHaiku45Model, resolveHaikuModelId },
    "@/lib/flags/keys": {},
    "./tokenPassFallback": { createTokenPassFallbackMiddleware: () => ({ specificationVersion: "v4" }) },
    "@/app/api/ai/_lib/teamProviderGuard": { createTeamProviderGuardMiddleware: () => ({ specificationVersion: "v4" }) },
    "@/lib/aiProviders": providers,
    "@/lib/aiAllowancePolicy": { FREE_TEAM_AI_ALLOWANCE_USD: 1, PAID_TEAM_AI_ALLOWANCE_USD: 5 },
    "@/lib/aiUsageClassification": usageClassification,
    "@/lib/ai/customEndpoint": customEndpoint,
  };
  stubs["@/app/api/ai/_lib/aiFunding"] = createAiFundingStub(stubs);
  return loadModule("src/app/api/ai/_lib/modelProvider.ts", stubs, { cache: new Map() });
}

function chatTitleModels(api) {
  const resolved = api.resolveAiModel("claude", "claude-haiku-5-5", platformCredential);
  const retryWrapped = wrapLanguageModel({
    model: resolved,
    middleware: {
      specificationVersion: "v4",
      wrapGenerate: async ({ doGenerate }) => doGenerate(),
    },
  });
  api.inheritAiModelUsage(retryWrapped, resolved);
  return { resolved, retryWrapped };
}

test("the direct chat title model carries the owning team tag", () => {
  const api = harness();
  const { resolved } = chatTitleModels(api);
  assert.deepEqual(api.providerOptionsForAiModel(resolved, "chat", tags)?.gateway?.tags, expectedTags);
});

test("the automatic retry wrapper around the chat title model carries the owning team tag", () => {
  const api = harness();
  const { retryWrapped } = chatTitleModels(api);
  assert.deepEqual(api.providerOptionsForAiModel(retryWrapped, "chat", tags)?.gateway?.tags, expectedTags);
});

