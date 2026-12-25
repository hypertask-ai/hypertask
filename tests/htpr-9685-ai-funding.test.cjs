const assert = require("node:assert/strict");
const test = require("node:test");
const ai = require("ai");
const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const catalog = loadModule("src/lib/aiModelOptions.ts");
const providers = loadModule("src/lib/aiProviders.ts");
const policy = loadModule("src/lib/aiAllowancePolicy.ts");
const fallback = loadModule("src/app/api/ai/chat/stream/modelFallback.ts");
const forcedTeamKey = loadModule("src/lib/ai/forcedTeamKey.ts");
const auto = loadModule("src/app/api/ai/_lib/autoModel.ts");

const SHARED_KEY = "vck_fixture_shared_gateway";
const MANAGED_KEY = "vck_fixture_managed_gateway";
const CUSTOMER_CLAUDE_KEY = "sk-ant-customer-fixture";
const CUSTOMER_OPENAI_KEY = "sk-openai-customer-fixture";
const FORCED_OPENAI_KEY = "sk-openai-forced-fixture";
const PLATFORM_ANTHROPIC_KEY = "sk-ant-platform-fixture";

const ENV_KEYS = [
  "NODE_ENV",
  "VERCEL_ENV",
  "AI_GATEWAY_API_KEY",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MONTHLY_CREDIT_USD",
  "HYPERTASK_ALLOW_PAID_VERCEL_GATEWAY_FALLBACK",
  "ERROR_BOARD_PROJECT_ID",
];

function saveEnv() {
  const snapshot = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  return () => {
    for (const [key, value] of Object.entries(snapshot)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function createFakeRedis() {
  const store = new Map();
  return {
    store,
    get: async (key) => (store.has(key) ? store.get(key) : null),
    set: async (key, value, ...args) => {
      if (args.includes("NX") && store.has(key)) return null;
      store.set(key, String(value));
      return "OK";
    },
    incr: async (key) => {
      const next = Number(store.get(key) ?? 0) + 1;
      store.set(key, String(next));
      return next;
    },
    incrby: async (key, amount) => {
      const next = Number(store.get(key) ?? 0) + Number(amount);
      store.set(key, String(next));
      return next;
    },
    expire: async () => 1,
  };
}

function createHarness({
  plan = "Pro",
  comped = false,
  anthropicApiKey = PLATFORM_ANTHROPIC_KEY,
  anthropicSpentUsd = 0,
  anthropicLimitUsd = 200,
  allowPaidGatewayFallback = false,
  byokRows = {},
  agentRows = {},
  beforePrice = async () => {},
  forcedRow = null,
  anthropicError = null,
  anthropicStreamChunks = null,
  anthropicFinish = "stop",
  gatewayFinish = "stop",
  gatewayError = null,
  gatewayStreamChunks = null,
  redis = createFakeRedis(),
} = {}) {
  const restoreEnv = saveEnv();
  process.env.NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  process.env.AI_GATEWAY_API_KEY = SHARED_KEY;
  process.env.ANTHROPIC_MONTHLY_CREDIT_USD = String(anthropicLimitUsd);
  if (anthropicApiKey) process.env.ANTHROPIC_API_KEY = anthropicApiKey;
  else delete process.env.ANTHROPIC_API_KEY;
  if (allowPaidGatewayFallback) process.env.HYPERTASK_ALLOW_PAID_VERCEL_GATEWAY_FALLBACK = "true";
  else delete process.env.HYPERTASK_ALLOW_PAID_VERCEL_GATEWAY_FALLBACK;

  const providerCalls = [];
  const reportedErrors = [];
  const usageRows = [];
  const turns = [];
  const pending = [];
  const fundingOrder = [];
  const allowanceCalls = [];

  const prisma = {
    team: {
      findUnique: async () => ({
        id: "team-1",
        aiProviderSettings: {},
        compedUntil: comped ? new Date("2099-01-01T00:00:00Z") : null,
        compedPlan: comped ? "Pro" : null,
      }),
    },
    teamByokApiKey: {
      findFirst: async ({ where }) => (where?.alwaysUse ? forcedRow : null),
      findUnique: async ({ where }) => {
        const provider = where.teamId_provider.provider;
        const row = byokRows[provider];
        if (!row) return null;
        return typeof row === "string"
          ? { id: `row-${provider}`, updatedAt: new Date("2026-11-01T00:00:00Z"), enabled: true, ciphertext: row }
          : row;
      },
    },
    agentByokApiKey: {
      findUnique: async ({ where }) => {
        const ciphertext = agentRows[where.agentId_provider.provider];
        return ciphertext ? { enabled: true, ciphertext } : null;
      },
    },
    aiUsage: {
      aggregate: async () => ({ _sum: { costUsd: anthropicSpentUsd } }),
      create: async ({ data }) => {
        usageRows.push(data);
        return data;
      },
    },
  };

  const makeModel = (providerName, apiKey) => (modelId) => ({
    specificationVersion: "v4",
    provider: providerName,
    modelId,
    supportedUrls: {},
    doGenerate: async (params) => {
      fundingOrder.push(providerName);
      providerCalls.push({ provider: providerName, apiKey, modelId, mode: "generate", params });
      if (providerName === "anthropic" && anthropicError) throw anthropicError;
      if (providerName === "gateway" && gatewayError) throw gatewayError;
      return {
        content: [{ type: "text", text: `ok:${providerName}:${modelId}` }],
        usage: { inputTokens: { total: 1000 }, outputTokens: { total: 200 } },
        finishReason: { unified: providerName === "anthropic" ? anthropicFinish : gatewayFinish },
      };
    },
    doStream: async (params) => {
      fundingOrder.push(providerName);
      providerCalls.push({ provider: providerName, apiKey, modelId, mode: "stream", params });
      const streamChunks = providerName === "anthropic" ? anthropicStreamChunks : gatewayStreamChunks;
      if (streamChunks) {
        return {
          stream: new ReadableStream({
            pull(controller) {
              const chunk = streamChunks.shift();
              if (chunk instanceof Error) controller.error(chunk);
              else if (chunk) controller.enqueue(chunk);
              else controller.close();
            },
          }),
        };
      }
      if (providerName === "anthropic" && anthropicError) throw anthropicError;
      if (providerName === "gateway" && gatewayError) throw gatewayError;
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "text-delta", id: "1", delta: `ok:${providerName}:${modelId}` });
            controller.enqueue({
              type: "finish",
              usage: { inputTokens: { total: 1000 }, outputTokens: { total: 200 } },
              finishReason: { unified: providerName === "gateway" ? gatewayFinish : "stop" },
            });
            controller.close();
          },
        }),
      };
    },
  });

  const makeClient = (providerName) => ({ apiKey }) =>
    Object.assign(makeModel(providerName, apiKey), {
      chat: makeModel(providerName, apiKey),
      imageModel: makeModel(`${providerName}-image`, apiKey),
      tools: { webSearch_20250305: () => ({}), webSearch: () => ({}) },
    });

  const flagsStub = {
    isFeatureEnabled: async (key) => {
      if (key === "htpr-8049-always-use-this-key") return Boolean(forcedRow);
      return false;
    },
  };

  const aiFunding = loadModule("src/app/api/ai/_lib/aiFunding.ts", {
    "@ai-sdk/anthropic": { createAnthropic: makeClient("anthropic") },
    "@ai-sdk/openai": { createOpenAI: makeClient("openai") },
    "@openrouter/ai-sdk-provider": { createOpenRouter: makeClient("openrouter") },
    ai: { ...ai, createGateway: makeClient("gateway") },
    "@/lib/prisma": { default: prisma },
    "@/lib/redis": { getRedis: async () => redis },
    "@/lib/errors/reportError": {
      reportError: async (report) => {
        reportedErrors.push(report);
      },
    },
    "@/lib/flags": flagsStub,
    "@/lib/aiProviders": providers,
  });

  const planGate = loadModule("src/app/api/ai/_lib/planGate.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/planFromStripePriceId": loadModule("src/lib/planFromStripePriceId.ts"),
    "@/lib/internalCompTeams": { isInternalCompTeam: () => false },
    "@/lib/teamComp": { applyTeamComp: (_team, base) => base },
    "@/lib/subscriptionAccess": { pickEntitlingSubscriptionRow: () => null, subscriptionStatusGrantsAccess: () => false },
    "@/lib/aiModelOptions": catalog,
    "@/app/api/ai/_lib/aiFunding": aiFunding,
  });
  planGate.storePlanIdForProject = async () => plan;

  const modelProvider = loadModule("src/app/api/ai/_lib/modelProvider.ts", {
    "@/lib/net/fetchWithoutBrotli": { fetchWithoutBrotli: async () => { throw new Error("no network"); } },
    "@vercel/functions": { waitUntil: (promise) => pending.push(promise) },
    "./aiUsage": { logAiUsage: async (row) => usageRows.push(row) },
    "@/lib/ai/prompts/registry": { identifyPrompt: () => ({ promptId: "fixture", promptVersion: "1" }) },
    "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async (turn) => turns.push(turn) },
    "@/lib/errors/reportError": { reportError: async (report) => reportedErrors.push(report) },
    ai,
    "@/app/api/ai/_lib/aiFunding": aiFunding,
    "@/app/api/ai/_lib/sharedAllowance": {
      createImageAllowanceMiddleware: () => ({ specificationVersion: "v4" }),
      createSharedAllowanceMiddleware: (args) => {
        allowanceCalls.push(args);
        return {
          specificationVersion: "v4",
          wrapGenerate: async ({ doGenerate }) => {
            fundingOrder.push("allowance");
            return doGenerate();
          },
          wrapStream: async ({ doStream }) => {
            fundingOrder.push("allowance");
            return doStream();
          },
        };
      },
      gatewayCatalogModelSlug: (slug) => slug,
      modelPricing: async () => {
        await beforePrice();
        return { inputUsdPerToken: 0.000001, outputUsdPerToken: 0.000005 };
      },
      modelCostUsd: (p, i, o) => i * p.inputUsdPerToken + o * p.outputUsdPerToken,
      sharedAiAllowanceErrorMessage: () => null,
      teamAllowanceSnapshot: async () => null,
    },
    "@/lib/aiModelOptions": catalog,
    "@/lib/aiProviders": providers,
    "@/lib/aiAllowancePolicy": policy,
    "@/lib/aiUsageClassification": loadModule("src/lib/aiUsageClassification.ts"),
    "@/lib/ai/customEndpoint": loadModule("src/lib/ai/customEndpoint.ts"),
    "@/app/api/ai/_lib/planGate": planGate,
  });

  const byokKeys = loadModule("src/app/api/ai/_lib/byokKeys.ts", {
    ai,
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": flagsStub,
    "@/lib/ai/forcedTeamKey": forcedTeamKey,
    "@/lib/ai/modelFundingGuard": { fallbackRunsOnOurOwnGatewayKey: () => false },
    "@/lib/crypto/byokCipher": { decryptByokSecret: (value) => value },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/app/api/ai/_lib/modelProvider": modelProvider,
    "@/lib/aiModelOptions": catalog,
    "@/lib/aiProviders": providers,
    "@/lib/ai/customEndpoint": loadModule("src/lib/ai/customEndpoint.ts"),
    "@/app/api/ai/_lib/autoModel": auto,
    "@/app/api/ai/_lib/aiFunding": aiFunding,
    "@/app/api/ai/_lib/managedGatewayKeys": { MANAGED_TEAM_GATEWAY_PROVIDER: "managed_gateway" },
    "@/app/api/ai/_lib/planGate": planGate,
    "@/app/api/ai/chat/stream/modelFallback": fallback,
  });

  return {
    aiFunding,
    planGate,
    modelProvider,
    byokKeys,
    providerCalls,
    reportedErrors,
    usageRows,
    turns,
    fundingOrder,
    allowanceCalls,
    redis,
    restore: restoreEnv,
    flush: async () => {
      await Promise.all(pending.splice(0));
      await new Promise((resolve) => setTimeout(resolve, 10));
    },
  };
}

test("Hypertask-paid Auto picks the cheapest Claude model for the job and never hits gateway while Anthropic credit remains", async () => {
  for (const plan of ["Free", "Pro", "AI"]) {
    const taskWriterPick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan });
    assert.equal(taskWriterPick.modelKey, "claude-haiku-5-5", `${plan} taskWriter`);
    const hyperPick = auto.pickAutoModelOption({ feature: "hyperAi", settings: {}, plan });
    assert.equal(hyperPick.modelKey, plan === "Free" ? "claude-haiku-5-5" : "claude-sonnet-5-5", `${plan} hyperAi`);
    const boardPick = auto.pickAutoModelOption({ feature: "boardGeneration", settings: {}, plan });
    assert.equal(boardPick.modelKey, plan === "Free" ? "claude-haiku-5-5" : "claude-opus-5-5", `${plan} boardGeneration`);
  }

  for (const [label, config] of [
    ["Free", { plan: "Free", byokRows: {} }],
    ["Pro", { plan: "Pro", byokRows: { managed_gateway: MANAGED_KEY } }],
    ["AI", { plan: "AI", byokRows: { managed_gateway: MANAGED_KEY } }],
    ["Comped Pro", { plan: "Pro", comped: true, byokRows: {} }],
    ["BYOK included allowance (no own key)", { plan: "BYOK", byokRows: {} }],
  ]) {
    const h = createHarness({ ...config, anthropicSpentUsd: 45, anthropicLimitUsd: 200 });
    try {
      const autoPick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: config.plan });
      if (config.plan !== "BYOK") assert.ok(autoPick, `${label}: Auto must pick a model`);
      const pick = autoPick ?? catalog.getAiModelOptionById("claude-haiku-5-5", true);
      assert.equal(pick.modelKey, "claude-haiku-5-5", label);

      const credential = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
        trustedTeamId: "team-1",
        userId: 985,
      });
      assert.equal(h.aiFunding.isPlatformAnthropicCredential(credential), true, `${label}: must use platform Anthropic credential`);
      assert.equal(credential.apiKey, PLATFORM_ANTHROPIC_KEY);

      const model = h.modelProvider.resolveAiModel(pick.source, pick.model, credential, pick);
      const result = await model.doGenerate({ prompt: [] });
      await h.flush();

      assert.equal(h.providerCalls.length, 1, label);
      assert.equal(h.providerCalls[0].provider, "anthropic", `${label}: Hypertask-paid Auto call MUST NOT go to gateway while Anthropic credit remains`);
      assert.equal(h.providerCalls[0].apiKey, PLATFORM_ANTHROPIC_KEY, label);
      assert.equal(h.providerCalls[0].modelId, "claude-haiku-5-5", label);
      assert.match(result.content[0].text, /^ok:anthropic:/);
      assert.equal(h.usageRows[0].provider, "platform:anthropic", label);
      assert.equal(h.reportedErrors.length, 0, `${label}: no incident when direct Anthropic succeeds`);
    } finally {
      h.restore();
    }
  }
});

test("BYOK teams with own Claude key, own OpenAI key, or forced key always use their own keys directly", async () => {
  const byokClaude = createHarness({
    plan: "BYOK",
    byokRows: { claude: CUSTOMER_CLAUDE_KEY },
  });
  try {
    const claudePick = auto.pickAutoModelOption({
      feature: "taskWriter",
      settings: {},
      plan: "BYOK",
      byokProviderFlags: [{ provider: "claude", enabled: true }],
    });
    assert.equal(claudePick.modelKey, "claude-haiku-5-5");
    const claudeCred = await byokClaude.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(
      claudePick,
      [{ provider: "claude", enabled: true }],
      { trustedTeamId: "team-1", userId: 985 },
    );
    assert.equal(claudeCred, CUSTOMER_CLAUDE_KEY);
    const claudeModel = byokClaude.modelProvider.resolveAiModel("claude", claudePick.directModel, claudeCred, claudePick);
    await claudeModel.doGenerate({ prompt: [] });
    await byokClaude.flush();
    assert.equal(byokClaude.providerCalls[0].provider, "anthropic");
    assert.equal(byokClaude.providerCalls[0].apiKey, CUSTOMER_CLAUDE_KEY);
    assert.equal(byokClaude.usageRows[0].provider, "byok:claude");
  } finally {
    byokClaude.restore();
  }

  const byokOpenAi = createHarness({
    plan: "BYOK",
    byokRows: { openai: CUSTOMER_OPENAI_KEY },
  });
  try {
    const openaiPick = auto.pickAutoModelOption({
      feature: "aiChat",
      settings: {},
      plan: "BYOK",
      byokProviderFlags: [{ provider: "openai", enabled: true }],
    });
    assert.equal(openaiPick.source, "openai");
    const openaiCred = await byokOpenAi.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(
      openaiPick,
      [{ provider: "openai", enabled: true }],
      { trustedTeamId: "team-1", userId: 985 },
    );
    assert.equal(openaiCred, CUSTOMER_OPENAI_KEY);
    const openaiModel = byokOpenAi.modelProvider.resolveAiModel("openai", openaiPick.model, openaiCred, openaiPick);
    await openaiModel.doGenerate({ prompt: [] });
    await byokOpenAi.flush();
    assert.equal(byokOpenAi.providerCalls[0].provider, "openai");
    assert.equal(byokOpenAi.providerCalls[0].apiKey, CUSTOMER_OPENAI_KEY);
    assert.equal(byokOpenAi.usageRows[0].provider, "byok:openai");
  } finally {
    byokOpenAi.restore();
  }

  const forced = createHarness({
    plan: "Pro",
    forcedRow: { provider: "openai" },
    byokRows: { openai: FORCED_OPENAI_KEY, managed_gateway: MANAGED_KEY },
  });
  try {
    const forcedPick = auto.pickAutoModelOption({
      feature: "aiChat",
      settings: {},
      plan: "Pro",
      forcedProvider: "openai",
    });
    assert.equal(forcedPick.source, "openai");
    const forcedCred = await forced.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(
      forcedPick,
      [],
      { trustedTeamId: "team-1", userId: 985 },
    );
    assert.equal(forcedCred, FORCED_OPENAI_KEY);
    const forcedModel = forced.modelProvider.resolveAiModel("openai", forcedPick.model, forcedCred, forcedPick);
    await forcedModel.doGenerate({ prompt: [] });
    await forced.flush();
    assert.equal(forced.providerCalls[0].provider, "openai");
    assert.equal(forced.providerCalls[0].apiKey, FORCED_OPENAI_KEY);
  } finally {
    forced.restore();
  }
});

test("a specific model picked by the user is respected even when Auto prefers Claude", async () => {
  const h = createHarness({
    plan: "Pro",
    byokRows: { managed_gateway: MANAGED_KEY },
    anthropicSpentUsd: 10,
  });
  try {
    const pickedOpenAi = catalog.getAiModelOptionById("gpt-6-luna");
    const cred = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pickedOpenAi, [], {
      trustedTeamId: "team-1",
      userId: 985,
    });
    assert.equal(cred, MANAGED_KEY);
    const model = h.modelProvider.resolveAiModel(pickedOpenAi.source, pickedOpenAi.model, cred, pickedOpenAi);
    await model.doGenerate({ prompt: [] });
    await h.flush();
    assert.equal(h.providerCalls[0].provider, "gateway");
    assert.equal(h.providerCalls[0].modelId, "openai/gpt-6-luna");
    assert.equal(h.providerCalls[0].apiKey, MANAGED_KEY);
    assert.equal(h.reportedErrors.length, 0);
  } finally {
    h.restore();
  }
});

test("local Anthropic spend above the $200 estimate never locks out direct Anthropic (HTPR-10560)", async () => {
  for (const spent of [200.54, 500]) {
    const h = createHarness({
      plan: "Pro",
      byokRows: { managed_gateway: MANAGED_KEY },
      anthropicSpentUsd: spent,
      anthropicLimitUsd: 200,
    });
    try {
      const credit = await h.aiFunding.getAnthropicMonthlyCreditState();
      assert.equal(credit.available, true, `$${spent}: local spend estimate must not mark Anthropic unavailable`);
      assert.equal(credit.fallbackReason, null);
      assert.equal(credit.spentUsd, spent);
      assert.equal(credit.limitUsd, 200);
      assert.equal(credit.remainingUsd, 0);

      const pick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: "Pro" });
      const cred = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
        trustedTeamId: "team-1",
        userId: 985,
      });
      assert.equal(h.aiFunding.isPlatformAnthropicCredential(cred), true);
      assert.equal(cred.apiKey, PLATFORM_ANTHROPIC_KEY);
      const model = h.modelProvider.resolveAiModel(pick.source, pick.model, cred, pick);
      const result = await model.doGenerate({ prompt: [] });
      await h.flush();

      assert.equal(h.providerCalls.length, 1);
      assert.equal(h.providerCalls[0].provider, "anthropic");
      assert.equal(h.providerCalls[0].apiKey, PLATFORM_ANTHROPIC_KEY);
      assert.match(result.content[0].text, /^ok:anthropic:/);
      assert.equal(h.usageRows[0].provider, "platform:anthropic");
      assert.equal(h.reportedErrors.length, 0);
    } finally {
      h.restore();
    }
  }
});

test("real Anthropic credit exhaustion starts a short cooldown and never calls paid Vercel Gateway by default", async () => {
  const h = createHarness({
    plan: "Pro",
    byokRows: { managed_gateway: MANAGED_KEY },
    anthropicSpentUsd: 30.34,
    anthropicError: Object.assign(new Error("credit balance is too low"), { statusCode: 402 }),
  });
  try {
    const pick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: "Pro" });
    const cred = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
      trustedTeamId: "team-1",
      userId: 985,
    });
    assert.equal(h.aiFunding.isPlatformAnthropicCredential(cred), true);
    assert.equal(cred.fallbackGatewayApiKey, undefined);
    const model = h.modelProvider.resolveAiModel(pick.source, pick.model, cred, pick);
    await assert.rejects(model.doGenerate({ prompt: [] }), /credit_exhausted/);
    await h.flush();

    assert.deepEqual(h.providerCalls.map((call) => call.provider), ["anthropic"]);
    assert.equal(h.usageRows.length, 1);
    assert.equal(h.usageRows[0].provider, "platform:anthropic");
    assert.equal(h.usageRows[0].outcome, "failed");
    assert.ok(h.reportedErrors.some((report) => report.urgent && report.extra?.cause === "anthropic_error"));

    const credit = await h.aiFunding.getAnthropicMonthlyCreditState();
    assert.equal(credit.available, false);
    assert.equal(credit.fallbackReason, "anthropic_credit_exhausted");
    assert.equal(credit.spentUsd, 30.34);
    assert.equal(credit.configured, true);
    assert.equal(credit.limitUsd, 200);
    assert.equal(credit.remainingUsd, 169.66);

    const afterCooldown = new Date(Date.now() + h.aiFunding.ANTHROPIC_CREDIT_EXHAUSTED_COOLDOWN_SECONDS * 1000 + 1000);
    const expired = await h.aiFunding.getAnthropicMonthlyCreditState(afterCooldown);
    assert.equal(expired.available, true);
    assert.equal(expired.fallbackReason, null);

    const cooldownCred = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
      trustedTeamId: "team-1",
      userId: 985,
    });
    assert.equal(cooldownCred, undefined, "paid gateway credential must be withheld while cooldown is active");
    await h.flush();
    assert.ok(h.reportedErrors.some((report) => report.urgent && report.extra?.cause === "anthropic_credit_exhausted"));

    h.modelProvider.registerManagedGatewayKey(MANAGED_KEY);
    const gatewayModel = h.modelProvider.resolveAiModel("claude", "claude-haiku-5-5", MANAGED_KEY);
    await assert.rejects(
      gatewayModel.doGenerate({ prompt: [] }),
      /Direct Anthropic AI credit is unavailable and paid Vercel Gateway fallback is disabled/,
    );
    await h.flush();
    assert.deepEqual(h.providerCalls.map((call) => call.provider), ["anthropic"]);
    assert.equal(h.providerCalls.filter((call) => call.provider === "gateway").length, 0);
  } finally {
    h.restore();
  }
});

test("real Anthropic credit exhaustion falls back to gateway only when explicitly allowed", async () => {
  const h = createHarness({
    plan: "Pro",
    byokRows: { managed_gateway: MANAGED_KEY },
    anthropicSpentUsd: 30.34,
    allowPaidGatewayFallback: true,
    anthropicError: Object.assign(new Error("credit balance is too low"), { statusCode: 402 }),
  });
  try {
    const pick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: "Pro" });
    const cred = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
      trustedTeamId: "team-1",
      userId: 985,
    });
    assert.equal(h.aiFunding.isPlatformAnthropicCredential(cred), true);
    assert.equal(cred.fallbackGatewayApiKey, MANAGED_KEY);
    const model = h.modelProvider.resolveAiModel(pick.source, pick.model, cred, pick);
    const result = await model.doGenerate({ prompt: [] });
    await h.flush();

    assert.deepEqual(h.providerCalls.map((call) => call.provider), ["anthropic", "gateway"]);
    assert.match(result.content[0].text, /^ok:gateway:/);
    assert.deepEqual(h.usageRows.map((row) => [row.provider, row.outcome]), [["gateway", "ok"]]);
    const credit = await h.aiFunding.getAnthropicMonthlyCreditState();
    assert.equal(credit.available, false);
    assert.equal(credit.fallbackReason, "anthropic_credit_exhausted");

    const nextCred = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
      trustedTeamId: "team-1",
      userId: 985,
    });
    assert.equal(nextCred, MANAGED_KEY);
    await h.flush();
    assert.ok(h.reportedErrors.some((report) => report.urgent && report.extra?.cause === "anthropic_credit_exhausted"));
    const nextModel = h.modelProvider.resolveAiModel(pick.source, pick.model, nextCred, pick);
    const nextResult = await nextModel.doGenerate({ prompt: [] });
    await h.flush();
    assert.match(nextResult.content[0].text, /^ok:gateway:/);
    assert.equal(h.providerCalls.filter((call) => call.provider === "anthropic").length, 1);
    assert.equal(h.providerCalls.filter((call) => call.provider === "gateway").length, 2);
  } finally {
    h.restore();
  }
});

test("direct Anthropic runtime error falls back automatically to Vercel Gateway, keeps Anthropic spend untouched, and files one urgent report per day", async () => {
  const h = createHarness({
    plan: "Pro",
    byokRows: { managed_gateway: MANAGED_KEY },
    anthropicSpentUsd: 12.5,
    allowPaidGatewayFallback: true,
    anthropicError: Object.assign(new Error("Anthropic 529 overloaded"), { statusCode: 529 }),
  });
  try {
    const pick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: "Pro" });

    for (let i = 0; i < 2; i += 1) {
      const cred = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
        trustedTeamId: "team-1",
        userId: 985,
      });
      assert.equal(h.aiFunding.isPlatformAnthropicCredential(cred), true);
      const model = h.modelProvider.resolveAiModel(pick.source, pick.model, cred, pick);
      const result = await model.doGenerate({ prompt: [] });
      assert.match(result.content[0].text, /^ok:gateway:anthropic\/claude-haiku-5\.5$/);
    }
    await h.flush();

    assert.equal(h.providerCalls.filter((c) => c.provider === "anthropic").length, 2);
    assert.equal(h.providerCalls.filter((c) => c.provider === "gateway").length, 2);
    assert.equal(h.usageRows.length, 2);
    assert.ok(h.usageRows.every((row) => row.provider === "gateway" && row.outcome === "ok"), "fallback usage must log as gateway, never platform:anthropic");
    assert.equal(await h.aiFunding.getAnthropicMonthlySpendUsd(), 12.5, "gateway fallback must not consume Anthropic monthly credit");
    const fundingReports = h.reportedErrors.filter((r) => r.extra?.cause === "anthropic_error");
    assert.equal(fundingReports.length, 1);
    assert.equal(fundingReports[0].urgent, true);
    assert.equal(fundingReports[0].extra.anthropicSpentUsd, 12.5);
    assert.match(fundingReports[0].message, /overloaded/);
    assert.equal(fundingReports[0].extra.errorClass, "overloaded");
    assert.equal(fundingReports[0].extra.statusCode, undefined);
  } finally {
    h.restore();
  }
});

test("the team allowance caps direct Anthropic calls, runs before the call, and is reserved exactly once", async () => {
  const h = createHarness({
    plan: "Pro",
    byokRows: { managed_gateway: MANAGED_KEY },
    anthropicSpentUsd: 10,
  });
  try {
    const pick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: "Pro" });
    const cred = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
      trustedTeamId: "team-1",
      userId: 985,
    });
    assert.equal(h.aiFunding.isPlatformAnthropicCredential(cred), true);
    const model = h.modelProvider.resolveAiModel(pick.source, pick.model, cred, pick);
    const providerOptions = h.modelProvider.providerOptionsForAiModel(model, "chat", {
      teamId: "team-1",
      projectId: 15,
      userId: 985,
    });
    const result = await model.doGenerate({ prompt: [], providerOptions });
    await h.flush();

    assert.match(result.content[0].text, /^ok:anthropic:/);
    assert.equal(h.allowanceCalls.length, 1, "one reservation must cover the direct Anthropic call");
    assert.equal(h.allowanceCalls[0].gatewayApiKey, undefined, "paid gateway key is withheld unless fallback is explicitly allowed");
    assert.equal(h.allowanceCalls[0].fundingSource, "managed");
    assert.equal(h.fundingOrder[0], "allowance", "the cap must run before the direct Anthropic call");
    assert.equal(h.providerCalls.filter((call) => call.provider === "gateway").length, 0);
  } finally {
    h.restore();
  }
});

test("a Hypertask-paid Claude credential tags the gateway fallback with the owning team and reserves the allowance once", async () => {
  const h = createHarness({
    plan: "Pro",
    byokRows: { managed_gateway: MANAGED_KEY },
    anthropicSpentUsd: 10,
    allowPaidGatewayFallback: true,
    anthropicError: Object.assign(new Error("Anthropic 529 overloaded"), { statusCode: 529 }),
  });
  try {
    const pick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: "Pro" });
    const cred = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
      trustedTeamId: "team-1",
      userId: 985,
    });
    const model = h.modelProvider.resolveAiModel(pick.source, pick.model, cred, pick);
    const providerOptions = h.modelProvider.providerOptionsForAiModel(model, "chat", {
      teamId: "team-1",
      projectId: 15,
      userId: 985,
    });
    assert.ok(
      providerOptions.gateway.tags.includes("team:team-1"),
      "platform Anthropic models must carry the owning team tag so the fallback stays funded",
    );

    const result = await model.doGenerate({ prompt: [], providerOptions });
    await h.flush();

    assert.match(result.content[0].text, /^ok:gateway:/);
    const gatewayCall = h.providerCalls.find((call) => call.provider === "gateway");
    assert.deepEqual(gatewayCall.params.providerOptions.gateway.tags, providerOptions.gateway.tags);
    assert.equal(h.allowanceCalls.length, 1, "the gateway fallback must not reserve the allowance twice");
    assert.equal(h.fundingOrder[0], "allowance");
  } finally {
    h.restore();
  }
});

test("direct Anthropic stream error after initial metadata chunk falls back seamlessly to Vercel Gateway and reports urgently", async () => {
  const h = createHarness({
    plan: "Pro",
    byokRows: { managed_gateway: MANAGED_KEY },
    anthropicSpentUsd: 5,
    allowPaidGatewayFallback: true,
    anthropicStreamChunks: [
      { type: "stream-start", warnings: [] },
      { type: "response-metadata", id: "msg_1" },
      { type: "error", error: Object.assign(new Error("overloaded_error"), { statusCode: 529 }) },
    ],
  });
  try {
    const pick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: "Pro" });
    const cred = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
      trustedTeamId: "team-1",
      userId: 985,
    });
    const model = h.modelProvider.resolveAiModel(pick.source, pick.model, cred, pick);
    const streamed = await model.doStream({ prompt: [] });
    const reader = streamed.stream.getReader();
    const chunks = [];
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      chunks.push(next.value);
    }
    await h.flush();

    assert.equal(h.providerCalls.filter((c) => c.provider === "anthropic").length, 1);
    assert.equal(h.providerCalls.filter((c) => c.provider === "gateway").length, 1);
    assert.ok(chunks.some((c) => c.type === "text-delta" && c.delta.startsWith("ok:gateway:")));
    assert.equal(h.usageRows[0].provider, "gateway");
    assert.equal(await h.aiFunding.getAnthropicMonthlySpendUsd(), 5);
    const reports = h.reportedErrors.filter((r) => r.extra?.cause === "anthropic_error");
    assert.equal(reports.length, 1);
    assert.equal(reports[0].urgent, true);
  } finally {
    h.restore();
  }
});

test("a failed finish chunk before any content falls back to the gateway and reports urgently", async () => {
  const h = createHarness({
    plan: "Pro",
    byokRows: { managed_gateway: MANAGED_KEY },
    anthropicSpentUsd: 4,
    allowPaidGatewayFallback: true,
    anthropicStreamChunks: [
      { type: "stream-start", warnings: [] },
      { type: "finish", finishReason: { unified: "error" } },
    ],
  });
  try {
    const pick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: "Pro" });
    const cred = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
      trustedTeamId: "team-1",
      userId: 985,
    });
    const model = h.modelProvider.resolveAiModel(pick.source, pick.model, cred, pick);
    const result = await model.doStream({ prompt: [] });
    const chunks = [];
    for await (const chunk of result.stream) chunks.push(chunk);
    await h.flush();

    assert.deepEqual(h.providerCalls.map((call) => call.provider), ["anthropic", "gateway"]);
    assert.ok(chunks.some((chunk) => chunk.type === "text-delta" && chunk.delta.startsWith("ok:gateway:")));
    assert.equal(await h.aiFunding.getAnthropicMonthlySpendUsd(), 4);
    const reports = h.reportedErrors.filter((report) => report.extra?.cause === "anthropic_error");
    assert.equal(reports.length, 1);
    assert.equal(reports[0].urgent, true);
    assert.equal(reports[0].extra.fundingSource, "managed");
  } finally {
    h.restore();
  }
});

test("a non-streaming generation that finishes with an error falls back to the gateway and reports", async () => {
  const h = createHarness({
    plan: "Pro",
    byokRows: { managed_gateway: MANAGED_KEY },
    anthropicSpentUsd: 6,
    allowPaidGatewayFallback: true,
    anthropicFinish: "error",
  });
  try {
    const pick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: "Pro" });
    const cred = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
      trustedTeamId: "team-1",
      userId: 985,
    });
    const model = h.modelProvider.resolveAiModel(pick.source, pick.model, cred, pick);
    const result = await model.doGenerate({ prompt: [] });
    await h.flush();

    assert.match(result.content[0].text, /^ok:gateway:/);
    assert.deepEqual(h.providerCalls.map((call) => call.provider), ["anthropic", "gateway"]);
    assert.deepEqual(h.usageRows.map((row) => [row.provider, row.outcome]), [["platform:anthropic", "failed"], ["gateway", "ok"]]);
    assert.ok(
      (await h.aiFunding.getAnthropicMonthlySpendUsd()) > 6,
      "the replaced direct attempt's own tokens are still recorded",
    );
    const reports = h.reportedErrors.filter((report) => report.extra?.cause === "anthropic_error");
    assert.equal(reports.length, 1);
    assert.equal(reports[0].urgent, true);
  } finally {
    h.restore();
  }
});

for (const route of ["platform-credential", "managed-gateway"]) {
  for (const failure of ["error-chunk", "read-rejection"]) {
    test(`${route} ${failure} after text-start but before text falls back and never charges Anthropic credit`, async () => {
      const error = Object.assign(new Error("overloaded"), { statusCode: 529 });
      const h = createHarness({
        anthropicSpentUsd: 8,
        allowPaidGatewayFallback: true,
        anthropicStreamChunks: [
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "direct-text" },
          { type: "text-delta", id: "direct-text", delta: "" },
          failure === "error-chunk" ? { type: "error", error } : error,
        ],
      });
      try {
        h.modelProvider.registerManagedGatewayKey(MANAGED_KEY);
        const credential = route === "managed-gateway" ? MANAGED_KEY : {
          kind: "platform-anthropic",
          apiKey: PLATFORM_ANTHROPIC_KEY,
          fallbackGatewayApiKey: MANAGED_KEY,
        };
        const model = h.modelProvider.resolveAiModel("claude", "claude-sonnet-5-5", credential);
        const result = await model.doStream({ prompt: [] });
        const chunks = [];
        for await (const chunk of result.stream) chunks.push(chunk);
        await h.flush();

        assert.deepEqual(h.providerCalls.map((call) => call.provider), ["anthropic", "gateway"]);
        assert.ok(chunks.some((chunk) => chunk.type === "text-delta" && chunk.delta.startsWith("ok:gateway:")));
        assert.ok(chunks.every((chunk) => chunk.type !== "error" && chunk.id !== "direct-text"));
        assert.deepEqual(h.usageRows.map((row) => [row.provider, row.outcome]), [["gateway", "ok"]]);
        assert.equal(await h.aiFunding.getAnthropicMonthlySpendUsd(), 8);
        const reports = h.reportedErrors.filter((report) => report.extra?.cause === "anthropic_error");
        assert.equal(reports.length, 1);
        assert.equal(reports[0].urgent, true);
      } finally {
        h.restore();
      }
    });
  }
}

for (const failure of ["error-chunk", "read-rejection"]) {
  test(`Anthropic ${failure} after visible text reports without restarting generation`, async () => {
    const error = new Error("overloaded after text");
    const h = createHarness({
      anthropicStreamChunks: [
        { type: "text-delta", id: "direct-text", delta: "already visible" },
        failure === "error-chunk" ? { type: "error", error } : error,
      ],
    });
    try {
      const model = h.modelProvider.resolveAiModel("claude", "claude-sonnet-5-5", {
        kind: "platform-anthropic",
        apiKey: PLATFORM_ANTHROPIC_KEY,
        fallbackGatewayApiKey: MANAGED_KEY,
      });
      const result = await model.doStream({ prompt: [] });
      const reader = result.stream.getReader();
      assert.equal((await reader.read()).value.delta, "already visible");
      if (failure === "read-rejection") await assert.rejects(reader.read(), { message: "overloaded" });
      else {
        assert.equal((await reader.read()).value.error.message, "overloaded");
        assert.equal((await reader.read()).done, true);
      }
      await h.flush();
      assert.deepEqual(h.providerCalls.map((call) => call.provider), ["anthropic"]);
      assert.equal(h.reportedErrors.filter((report) => report.extra?.cause === "anthropic_error").length, 1);
    } finally {
      h.restore();
    }
  });
}

for (const aborted of [false, true]) {
  test(`Anthropic stream errors are reported without a gateway key, aborted=${aborted}`, async () => {
    const error = new Error("Anthropic stream failed");
    const h = createHarness({ anthropicStreamChunks: [{ type: "error", error }] });
    try {
      const model = h.modelProvider.resolveAiModel("claude", "claude-sonnet-5-5", {
        kind: "platform-anthropic",
        apiKey: PLATFORM_ANTHROPIC_KEY,
      });
      const abort = new AbortController();
      if (aborted) abort.abort();
      const result = await model.doStream({ prompt: [], abortSignal: abort.signal });
      const chunks = [];
      for await (const chunk of result.stream) chunks.push(chunk);
      await h.flush();
      assert.equal(chunks[0].error.message, "provider_error");
      assert.deepEqual(h.providerCalls.map((call) => call.provider), ["anthropic"]);
      assert.equal(h.reportedErrors.filter((report) => report.extra?.cause === "anthropic_error").length, 1);
    } finally {
      h.restore();
    }
  });
}

for (const route of ["platform-credential", "managed-gateway"]) {
  for (const mode of ["generate", "stream"]) {
    test(`${route} ${mode} records replaced direct usage before starting the gateway`, async () => {
      let releasePricing, pricingStarted;
      const pricingGate = new Promise((resolve) => { releasePricing = resolve; });
      const started = new Promise((resolve) => { pricingStarted = resolve; });
      const h = createHarness({
        anthropicSpentUsd: 6,
        allowPaidGatewayFallback: true,
        anthropicFinish: "error",
        anthropicStreamChunks: [{
          type: "finish", finishReason: { unified: "error" },
          usage: { inputTokens: { total: 1000 }, outputTokens: { total: 200 } },
        }],
        beforePrice: async () => { pricingStarted(); await pricingGate; },
      });
      try {
        h.modelProvider.registerManagedGatewayKey(MANAGED_KEY);
        const credential = route === "managed-gateway" ? MANAGED_KEY : {
          kind: "platform-anthropic", apiKey: PLATFORM_ANTHROPIC_KEY,
          fallbackGatewayApiKey: MANAGED_KEY,
        };
        const model = h.modelProvider.resolveAiModel("claude", "claude-sonnet-5-5", credential);
        h.modelProvider.configureAiModelUsage(model, { userId: 985, teamId: "team-1", feature: "chat" });
        const operation = mode === "generate" ? model.doGenerate({ prompt: [] }) : model.doStream({ prompt: [] });
        await started;
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(h.providerCalls.map((call) => call.provider), ["anthropic"]);
        releasePricing();
        const result = await operation;
        if (mode === "stream") for await (const _chunk of result.stream) {}
        assert.equal(await h.aiFunding.getAnthropicMonthlySpendUsd(), 6.002);
        assert.deepEqual(h.providerCalls.map((call) => call.provider), ["anthropic", "gateway"]);
        await h.flush();
        assert.deepEqual(h.usageRows.map((row) => [row.provider, row.outcome]), [["platform:anthropic", "failed"], ["gateway", "ok"]]);
        const directUsage = h.usageRows[0];
        assert.equal(directUsage.teamId, "team-1");
        assert.equal(directUsage.userId, 985);
        assert.equal(directUsage.feature, "chat");
        assert.equal(directUsage.inputTokens, 1000);
        assert.equal(directUsage.outputTokens, 200);
        assert.equal(directUsage.costUsd, 0.002);
      } finally {
        releasePricing();
        h.restore();
      }
    });
  }
}

for (const route of ["platform-credential", "managed-gateway"]) {
  test(`${route} a failed finish after visible text records billed Anthropic usage without restarting`, async () => {
    const h = createHarness({
      anthropicSpentUsd: 6,
      anthropicStreamChunks: [
        { type: "text-delta", id: "1", delta: "already visible" },
        { type: "finish", finishReason: { unified: "error" }, usage: { inputTokens: { total: 1000 }, outputTokens: { total: 200 } } },
      ],
    });
    try {
      h.modelProvider.registerManagedGatewayKey(MANAGED_KEY);
      const resolved = await h.aiFunding.resolveHypertaskAnthropicCredential({ fallbackGatewayApiKey: MANAGED_KEY });
      const credential = route === "managed-gateway" ? MANAGED_KEY : resolved.credential;
      const model = h.modelProvider.resolveAiModel("claude", "claude-sonnet-5-5", credential);
      const result = await model.doStream({ prompt: [] });
      const chunks = [];
      for await (const chunk of result.stream) chunks.push(chunk);
      await h.flush();
      assert.equal(chunks[0].delta, "already visible");
      assert.deepEqual(h.providerCalls.map((call) => call.provider), ["anthropic"]);
      assert.deepEqual(h.usageRows.map((row) => [row.provider, row.outcome]), [["platform:anthropic", "failed"]]);
      assert.equal(await h.aiFunding.getAnthropicMonthlySpendUsd(), 6.002);
      assert.ok(h.reportedErrors.some((report) => report.urgent && report.extra?.cause === "anthropic_error"));
    } finally {
      h.restore();
    }
  });
}

for (const mode of ["generate", "stream"]) {
  test(`a resolved gateway ${mode} error finish files an urgent incident without charging Anthropic`, async () => {
    const h = createHarness({ anthropicSpentUsd: 200, anthropicApiKey: "", allowPaidGatewayFallback: true, gatewayFinish: "error" });
    try {
      h.modelProvider.registerManagedGatewayKey(MANAGED_KEY);
      const model = h.modelProvider.resolveAiModel("claude", "claude-sonnet-5-5", MANAGED_KEY);
      if (mode === "generate") await model.doGenerate({ prompt: [] });
      else {
        const result = await model.doStream({ prompt: [] });
        for await (const _chunk of result.stream) {}
      }
      await h.flush();
      assert.deepEqual(h.providerCalls.map((call) => call.provider), ["gateway"]);
      assert.ok(h.reportedErrors.some((report) => report.urgent && report.extra?.cause === "gateway_error"));
      assert.deepEqual(h.usageRows.map((row) => [row.provider, row.outcome]), [["gateway", "failed"]]);
      assert.equal(await h.aiFunding.getAnthropicMonthlySpendUsd(), 200);
    } finally {
      h.restore();
    }
  });
}

for (const plan of ["Pro", "AI", "BYOK"]) {
  test(`${plan} Auto resolves agent and team credentials instead of trusting enabled flags`, async () => {
    for (const owner of ["agent", "team", "none"]) {
      const h = createHarness({
        plan,
        agentRows: owner === "agent" ? { openai: CUSTOMER_OPENAI_KEY } : {},
        byokRows: owner === "team" ? { openai: CUSTOMER_OPENAI_KEY } : {},
      });
      try {
        const lookup = { trustedTeamId: "team-1", userId: 985, agentId: "agent-1" };
        const flags = [{ provider: "openai", enabled: true }, { provider: "invented", enabled: true }];
        const funding = await h.byokKeys.resolveAutoFundingContext(lookup, plan, flags);
        assert.equal(funding.payer, owner === "none" ? "hypertask" : "customer");
        const pick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan, ...funding });
        assert.equal(catalog.getAiModelDefinition(pick.modelKey).provider, owner === "none" ? "anthropic" : "openai");
        const credential = await h.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, flags, lookup);
        if (owner === "none") assert.equal(h.aiFunding.isPlatformAnthropicCredential(credential), true);
        else assert.equal(credential, CUSTOMER_OPENAI_KEY);
      } finally {
        h.restore();
      }
    }
  });
}

test("provider credentials never enter funding messages, fingerprints, or signed exception text", async () => {
  const h = createHarness();
  try {
    for (const [cause, secret] of [
      ["anthropic_error", PLATFORM_ANTHROPIC_KEY],
      ["gateway_error", MANAGED_KEY],
    ]) {
      await h.aiFunding.reportAiFundingIncident({
        cause,
        reason: secret,
        modelId: secret,
        provider: cause === "anthropic_error" ? "anthropic" : "gateway",
        fundingSource: "managed",
        errorClass: h.aiFunding.classifySafeProviderError(
          Object.assign(new Error(secret), { name: secret, statusCode: 529, apiKey: secret, fallbackGatewayApiKey: secret }),
        ),
      });
      const report = h.reportedErrors.at(-1);
      const serialized = JSON.stringify(report);
      assert.equal(serialized.includes(secret), false);
      assert.match(report.message, /\(overloaded\)/);
      assert.doesNotMatch(report.message, /529/);
      assert.equal(report.extra.statusCode, undefined);
      assert.equal(report.extra.errorClass, "overloaded");
      assert.equal(report.fingerprintKey, `ai-funding:managed:${cause === "anthropic_error" ? "anthropic" : "gateway"}:${cause}:${new Date().toISOString().slice(0, 10)}`);
    }
  } finally {
    h.restore();
  }
});

for (const provider of ["anthropic", "gateway"]) {
  for (const mode of ["generate", "stream-start", "error-chunk", "read-rejection"]) {
    test(`${provider} ${mode} exposes only a safe error category, never provider credentials`, async () => {
      const secret = "short-private-credential";
      const error = Object.assign(new Error(secret), {
        name: secret, statusCode: 529, apiKey: secret,
        fallbackGatewayApiKey: secret, cause: new Error(secret),
      });
      const chunks = [
        { type: "text-delta", id: "1", delta: "already visible" },
        mode === "error-chunk" ? { type: "error", error } : error,
      ];
      const h = createHarness({
        anthropicSpentUsd: provider === "gateway" ? 200 : 0,
        anthropicApiKey: provider === "gateway" ? "" : PLATFORM_ANTHROPIC_KEY,
        allowPaidGatewayFallback: provider === "gateway",
        ...(provider === "anthropic"
          ? mode === "generate" || mode === "stream-start" ? { anthropicError: error } : { anthropicStreamChunks: chunks }
          : mode === "generate" || mode === "stream-start" ? { gatewayError: error } : { gatewayStreamChunks: chunks }),
      });
      try {
        h.modelProvider.registerManagedGatewayKey(MANAGED_KEY);
        const credential = provider === "gateway" ? MANAGED_KEY : {
          kind: "platform-anthropic", apiKey: PLATFORM_ANTHROPIC_KEY,
        };
        const model = h.modelProvider.resolveAiModel("claude", "claude-sonnet-5-5", credential);
        let caught;
        try {
          if (mode === "generate") await model.doGenerate({ prompt: [] });
          else {
            const result = await model.doStream({ prompt: [] });
            for await (const chunk of result.stream) if (chunk.type === "error") caught = chunk.error;
          }
        } catch (failure) {
          caught = failure;
        }
        await h.flush();
        assert.ok(caught instanceof Error);
        assert.equal(caught.message, "overloaded");
        assert.equal(caught.statusCode, 529);
        assert.equal(caught.cause, undefined);
        assert.equal(caught.apiKey, undefined);
        assert.equal(caught.fallbackGatewayApiKey, undefined);
        const observed = JSON.stringify([caught.message, caught.stack, caught, h.reportedErrors, h.turns]);
        for (const key of [secret, PLATFORM_ANTHROPIC_KEY, MANAGED_KEY]) assert.equal(observed.includes(key), false);
        assert.equal(h.providerCalls.length, 1);
        if (provider === "gateway") assert.ok(h.reportedErrors.some((report) => report.extra?.cause === "gateway_error"));
      } finally {
        h.restore();
      }
    });
  }
}

for (const isRetryable of [false, true]) {
  test(`provider error sanitization preserves SDK retries, retryable=${isRetryable}`, async () => {
    const { APICallError } = require("@ai-sdk/provider");
    const secret = "private-provider-detail";
    const error = new APICallError({
      message: secret, url: `https://upstream.invalid/${secret}`,
      requestBodyValues: { apiKey: secret }, responseBody: secret,
      responseHeaders: { authorization: secret }, statusCode: 503, isRetryable,
    });
    const h = createHarness({ anthropicError: error });
    try {
      const model = h.aiFunding.createFundingAnthropicLanguageModel("claude-sonnet-5-5", PLATFORM_ANTHROPIC_KEY);
      await assert.rejects(ai.generateText({ model, prompt: "hello", maxRetries: 1 }), (failure) => {
        assert.equal(JSON.stringify(failure).includes(secret), false);
        assert.equal(failure.message.includes(secret), false);
        return true;
      });
      assert.equal(h.providerCalls.length, isRetryable ? 2 : 1);
    } finally {
      h.restore();
    }
  });
}

test("sanitized provider errors retain the model-unavailable fallback", async () => {
  const h = createHarness({ anthropicError: new Error("model is unavailable") });
  try {
    const model = h.aiFunding.createFundingAnthropicLanguageModel("claude-sonnet-5-5", PLATFORM_ANTHROPIC_KEY);
    await assert.rejects(model.doGenerate({ prompt: [] }), (error) => {
      assert.deepEqual(fallback.previousModelForFailedStream("claude-sonnet-5-5", error, false, false), {
        model: "claude-sonnet-5", status: "model not available",
      });
      return true;
    });
  } finally {
    h.restore();
  }
});

test("provider error classification handles repeated invalid prefixes without a wildcard regex", () => {
  const h = createHarness();
  try {
    for (const [message, expected, gatewayExpected] of [
      ["invalid".repeat(20_000), "provider_error", "gateway_error"],
      [`${"invalid".repeat(20_000)} key`, "auth_or_refusal", "gateway_refusal"],
      ["key invalid", "provider_error", "gateway_error"],
    ]) {
      assert.equal(h.aiFunding.classifySafeProviderError(new Error(message)), expected);
      assert.equal(h.aiFunding.classifyGatewayFailureCause(new Error(message)), gatewayExpected);
    }
  } finally {
    h.restore();
  }
});

test("generation failure reports exclude credential-derived model metadata and provider text", async () => {
  const h = createHarness();
  try {
    const middleware = h.modelProvider.createUsageTracingMiddleware(
      { provider: PLATFORM_ANTHROPIC_KEY },
      MANAGED_KEY,
    );
    const error = Object.assign(new Error(PLATFORM_ANTHROPIC_KEY), { statusCode: 529 });
    await assert.rejects(middleware.wrapGenerate({
      params: { prompt: [] },
      doGenerate: async () => { throw error; },
    }), (caught) => caught === error);
    await h.flush();
    assert.equal(h.reportedErrors.length, 1);
    assert.deepEqual(h.reportedErrors[0], {
      message: "AI model generation failed",
      source: "server",
      fingerprintKey: "ai-generation:overloaded",
      extra: { route: "modelProvider", stage: "inference", errorClass: "overloaded" },
    });
  } finally {
    h.restore();
  }
});

test("funded batches stay off the gateway while direct Anthropic can serve or paid fallback is disabled", async () => {
  const available = createHarness({ anthropicSpentUsd: 10, allowPaidGatewayFallback: true });
  try {
    assert.equal(
      await available.aiFunding.fundedBatchAllowed({ gatewayApiKey: MANAGED_KEY, fundingSource: "managed", teamId: "team-1", userId: 985 }),
      false,
      "a funded batch must not spend gateway funds while the direct credit is available",
    );
    assert.equal(
      await available.aiFunding.fundedBatchAllowed({ gatewayApiKey: MANAGED_KEY, fundingSource: "customer", teamId: "team-1", userId: 985 }),
      true,
      "a customer key batch is unchanged",
    );
  } finally {
    available.restore();
  }

  const exhausted = createHarness({ anthropicSpentUsd: 200 });
  try {
    assert.equal(
      await exhausted.aiFunding.fundedBatchAllowed({ gatewayApiKey: MANAGED_KEY, fundingSource: "managed", teamId: "team-1", userId: 985 }),
      false,
      "local spend above the estimate never enables paid gateway batches by default",
    );
  } finally {
    exhausted.restore();
  }

  const gatewayOnly = createHarness({ anthropicSpentUsd: 200, anthropicApiKey: "", allowPaidGatewayFallback: true });
  try {
    assert.equal(
      await gatewayOnly.aiFunding.fundedBatchAllowed({ gatewayApiKey: MANAGED_KEY, fundingSource: "managed", teamId: "team-1", userId: 985 }),
      true,
      "paid gateway batches only run when explicitly allowed and direct Anthropic is unavailable",
    );
  } finally {
    gatewayOnly.restore();
  }

  assert.match(
    read("src/lib/ai/labelClassifier.ts"),
    /fundedBatchAllowed\(\{ gatewayApiKey: gatewayKey/,
  );
  assert.match(
    read("src/lib/slack/threadSummaryBatch.ts"),
    /fundedBatchAllowed\(\{ gatewayApiKey, fundingSource/,
  );
});

test("Auto keeps a paid team's own key route in play instead of forcing Claude", () => {
  const h = createHarness();
  const { isHypertaskPaidAutoContext } = h.aiFunding;
  const customerKey = [{ provider: "openai", enabled: true }];
  assert.equal(isHypertaskPaidAutoContext({ plan: "Pro", byokProviderFlags: customerKey }), false);
  assert.equal(isHypertaskPaidAutoContext({ plan: "AI", byokProviderFlags: customerKey }), false);
  assert.equal(isHypertaskPaidAutoContext({ plan: "BYOK", byokProviderFlags: customerKey }), false);
  assert.equal(isHypertaskPaidAutoContext({ plan: "Pro", byokProviderFlags: [{ provider: "openai", enabled: false }] }), true);
  assert.equal(isHypertaskPaidAutoContext({ plan: "Pro" }), true);
  assert.equal(isHypertaskPaidAutoContext({ plan: "Free", byokProviderFlags: customerKey }), true);
  assert.equal(isHypertaskPaidAutoContext({ plan: "Pro", byokProviderFlags: customerKey, payer: "hypertask" }), true);
  assert.equal(isHypertaskPaidAutoContext({ plan: "Pro", byokProviderFlags: customerKey, forcedProvider: "openai" }), false);
  h.restore();
});

test("missing ANTHROPIC_API_KEY falls back to gateway, succeeds, and reports once per day; gateway failure also reports urgently once per cause per day", async () => {
  const missing = createHarness({
    plan: "Free",
    anthropicApiKey: "",
    allowPaidGatewayFallback: true,
    byokRows: {},
  });
  try {
    const pick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: "Free" });
    for (let i = 0; i < 2; i += 1) {
      const cred = await missing.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
        trustedTeamId: "team-1",
        userId: 985,
      });
      assert.equal(cred, SHARED_KEY);
      const model = missing.modelProvider.resolveAiModel(pick.source, pick.model, cred, pick);
      const res = await model.doGenerate({ prompt: [] });
      assert.match(res.content[0].text, /^ok:gateway:/);
      assert.equal(missing.fundingOrder[0], "allowance", "the funded gateway model must reserve the allowance before the Anthropic-first attempt");
    }
    await missing.flush();
    const missingReports = missing.reportedErrors.filter((r) => r.extra?.cause === "anthropic_key_missing");
    assert.equal(missingReports.length, 1);
    assert.equal(missingReports[0].urgent, true);
  } finally {
    missing.restore();
  }

  const gatewayDown = createHarness({
    plan: "Pro",
    anthropicApiKey: "",
    allowPaidGatewayFallback: true,
    byokRows: { managed_gateway: MANAGED_KEY },
    gatewayError: Object.assign(new Error("Gateway credit balance depleted"), { statusCode: 402 }),
  });
  try {
    const pick = auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: "Pro" });
    for (let i = 0; i < 2; i += 1) {
      const cred = await gatewayDown.byokKeys.getByokOrTeamGatewayApiKeyForModelOption(pick, [], {
        trustedTeamId: "team-1",
        userId: 985,
      });
      const model = gatewayDown.modelProvider.resolveAiModel(pick.source, pick.model, cred, pick);
      await assert.rejects(model.doGenerate({ prompt: [] }), /credit_exhausted/);
    }
    await gatewayDown.flush();
    const creditReports = gatewayDown.reportedErrors.filter((r) => r.extra?.cause === "gateway_credit_exhausted");
    assert.equal(creditReports.length, 1);
    assert.equal(creditReports[0].urgent, true);
    const keyMissingReports = gatewayDown.reportedErrors.filter((r) => r.extra?.cause === "anthropic_key_missing");
    assert.equal(keyMissingReports.length, 1, "separate cause reports independently on the same day");
  } finally {
    gatewayDown.restore();
  }
});

test("reportError marks urgent tickets with priorityIndex 1 (Urgent) and dedupes daily even when PostHog captures", async () => {
  const restoreEnv = saveEnv();
  process.env.NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  process.env.ERROR_BOARD_PROJECT_ID = "15";
  const created = [];
  const redis = createFakeRedis();
  try {
    const mod = loadModule("src/lib/errors/reportError.ts", {
      "@/lib/prisma": {
        default: {
          section: { findMany: async () => [{ id: 4389, section_title: "Bugs" }] },
          label: { findFirst: async () => ({ id: 3 }) },
        },
      },
      "@/lib/aiAllowancePolicy": policy,
      "@/lib/flags": { isFeatureEnabled: async () => false },
      "@/lib/redis": { getRedis: async () => redis },
      "@/lib/mcp/tasks/services": {
        validateProjectAccess: async () => ({ project: { uniqueIdentifier: "HTPR", teamId: 1 } }),
        createTask: async (task) => {
          created.push(task);
        },
      },
      "./symbolicateStack": { symbolicateStack: async (stack) => ({ stack, resolvedFrames: 0 }) },
      "@/lib/telemetry/posthogErrorTracking": { capturePostHogException: async () => true },
    });

    const payload = {
      title: "[URGENT] AI fell back to Vercel Gateway: monthly Anthropic credit used up",
      message: "Month 2026-11 Anthropic spend: $200.00 / $200.00",
      source: "server",
      urgent: true,
      dedupeSeconds: 86400,
      fingerprintKey: "ai-funding:hypertask:anthropic:anthropic_credit_exhausted:2026-11-25",
    };
    await mod.reportError(payload);
    await mod.reportError(payload);

    assert.equal(created.length, 1);
    assert.equal(created[0].priorityIndex, 1);
    assert.equal(created[0].title, payload.title);
  } finally {
    restoreEnv();
  }
});

test("composeTask sends Auto instead of openai when no saved model exists on the board or writer", async () => {
  const dom = new JSDOM("");
  const saved = ["DOMParser", "fetch"].map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]);
  const writes = [];
  global.DOMParser = dom.window.DOMParser;
  global.fetch = async (url, options) => {
    writes.push({ url, body: JSON.parse(options.body) });
    return {
      ok: true,
      text: async () => '<h1 id="ai-generated-task-title">Task title</h1><p>Task body.</p>',
    };
  };
  try {
    const { createComposedTask } = loadModule("src/lib/ai/composeTask.ts", {
      "@/lib/httpClient": { getJson: async () => ({ sectionId: 12, section: "Todo", ranking: "a" }) },
      axios: { default: { get: async () => ({ data: { sectionId: 12, section: "Todo", ranking: "a" } }) } },
      "@/lib/deriveCurrentBoardBilling": { deriveCurrentBoardBilling: () => ({ byokProviderFlags: [] }) },
      "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getActiveFiltersFromProject: () => undefined },
      "@/utils/helperFunctions/Views/NewTaskViewDefaults": { getNewTaskViewDefaults: () => ({}) },
      "@/lib/createTaskAttachmentUploads": {
        startCreateTaskUpload: () => ({ id: "1", promise: Promise.resolve({ url: "https://files.hypertask.app/a" }) }),
        createTaskUploadById() {},
        retryCreateTaskUpload() {},
        bindCreateTaskUploads() {},
      },
      "@/utils/api/global/apiHelpers/createTaskGloballycontroller": {
        default: async (body) => ({
          resposne: { newTask: { id: 91, uniqueIndex: 44, projectId: body.projectId, sectionId: body.sectionId, ticketNumber: "HTPR-44" } },
        }),
      },
    });
    await createComposedTask({
      text: "Write release notes",
      files: [],
      project: { id: 7, uniqueIdentifier: "HTPR", teamId: "team-a", ai_custom_instructions: [] },
      userId: 985,
    });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].body.modelOptionId, "auto");
    assert.equal(writes[0].body.sourceSelected, undefined);
    assert.equal(writes[0].body.modelSelected, undefined);
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
    dom.window.close();
  }
});
