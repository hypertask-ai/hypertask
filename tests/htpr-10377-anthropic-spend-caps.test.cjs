const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:net");
const { spawn, spawnSync } = require("node:child_process");
const ai = require("ai");
const Redis = require("ioredis");

const { stubFlags } = require("./helpers/flags.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const TEAM = "htpr-10377-team";
const CAP_USD = 5;
const CAP_MICRO_USD = CAP_USD * 1_000_000;
const MANAGED_KEY = "vck_fixture_managed_10377";
const PLATFORM_ANTHROPIC_KEY = "sk-ant-platform-10377";
const JOURNAL_OLD_ENOUGH_MS = 26 * 60 * 1000;

let server;
let client;
let billedEnabled = false;
let gatewayFunding = {
  source: "managed",
  apiKey: MANAGED_KEY,
  managedKeyId: "managed-row-10377",
  managedKeyUpdatedAt: "2026-10-01T00:00:00Z",
};
let gatewayState = {
  reportCalls: 0,
  monthSpendUsd: 0,
  daySpendUsd: 0,
  systemSpendUsd: 0,
};

const originalFetch = global.fetch;
const originalEnv = {
  NODE_ENV: process.env.NODE_ENV,
  VERCEL_ENV: process.env.VERCEL_ENV,
  AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
  ANTHROPIC_MONTHLY_CREDIT_USD: process.env.ANTHROPIC_MONTHLY_CREDIT_USD,
};

function installFetch() {
  global.fetch = async (url) => {
    const value = String(url);
    if (value.endsWith("/models")) {
      return new Response(JSON.stringify({
        data: [
          { id: "test/model", pricing: { input: "0", output: "0.00005" } },
          { id: "anthropic/claude-sonnet-5.5", pricing: { input: "0.000003", output: "0.000015" } },
        ],
      }));
    }
    if (value.includes("/report?")) {
      gatewayState.reportCalls += 1;
      const query = new URL(value).searchParams;
      const isDay = query.get("start_date") === query.get("end_date");
      const total = isDay ? gatewayState.daySpendUsd : gatewayState.monthSpendUsd;
      if (total === 0 && gatewayState.systemSpendUsd === 0) {
        return new Response(JSON.stringify({ results: [] }));
      }
      return new Response(JSON.stringify({
        results: [
          { tag: query.get("tags"), total_cost: total },
          ...(gatewayState.systemSpendUsd > 0 && !isDay
            ? [{ tag: "included-with-hypertask", total_cost: gatewayState.systemSpendUsd }]
            : []),
        ],
      }));
    }
    throw new Error(`Unexpected fetch ${value}`);
  };
}

const allowanceFlags = stubFlags({
  "htpr-7692-allowance-drift-check": false,
  "htpr-7692-billed-cost": () => billedEnabled,
});

const sharedAllowance = loadModule("src/app/api/ai/_lib/sharedAllowance.ts", {
  "@/lib/redis": { getRedis: async () => client },
  "@/lib/flags": allowanceFlags,
  "@/app/api/ai/_lib/byokKeys": {
    getTeamGatewayFunding: async () => gatewayFunding,
  },
  "@/lib/errors/reportError": { reportError: async () => {} },
});

const { aiAllowancePeriod } = loadModule("src/lib/aiAllowancePolicy.ts");
const catalog = loadModule("src/lib/aiModelOptions.ts");
const providers = loadModule("src/lib/aiProviders.ts");
const policyLib = loadModule("src/lib/aiAllowancePolicy.ts");
const fallbackLib = loadModule("src/app/api/ai/chat/stream/modelFallback.ts");
const forcedTeamKey = loadModule("src/lib/ai/forcedTeamKey.ts");
const autoModel = loadModule("src/app/api/ai/_lib/autoModel.ts");

function monthPrefix(teamId = TEAM) {
  return `ai-allowance:${aiAllowancePeriod().key}:${teamId}`;
}

async function resetTeam(teamId = TEAM) {
  await client.flushall();
  sharedAllowance.resetGatewayPricingCacheForTests();
  billedEnabled = false;
  gatewayFunding = {
    source: "managed",
    apiKey: MANAGED_KEY,
    managedKeyId: "managed-row-10377",
    managedKeyUpdatedAt: "2026-10-01T00:00:00Z",
  };
  gatewayState = {
    reportCalls: 0,
    monthSpendUsd: 0,
    daySpendUsd: 0,
    systemSpendUsd: 0,
  };
  const prefix = monthPrefix(teamId);
  await client.set(`${prefix}:system-split-v1`, String(Date.now()));
  await client.set(`${prefix}:legacy-reconcile-complete`, "1");
  await client.set(`${prefix}:committed`, "0");
  await client.set(`${prefix}:system:committed`, "0");
}

function directParams(teamId = TEAM, userId = 985) {
  return {
    prompt: [],
    maxOutputTokens: 1,
    providerOptions: {
      gateway: {
        tags: [`team:${teamId}`, `user:${userId}`],
      },
    },
  };
}

test.before(async () => {
  const port = await new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  const redisArgs = ["--bind", "127.0.0.1", "--port", String(port), "--save", "", "--appendonly", "no"];
  server = spawnSync("redis-server", ["--version"]).status === 0
    ? spawn("redis-server", redisArgs)
    : spawn("docker", [
        "run",
        "--rm",
        "--network",
        "host",
        "ghcr.io/hypertask-ai/ci-redis:7-alpine@sha256:ff02b58f971e7d7d156a1267e283fcbbeee91773b6aa36c49dac28ecfe28eadf",
        "redis-server",
        ...redisArgs,
      ]);
  await new Promise((resolve, reject) => {
    let output = "";
    server.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes("Ready to accept connections")) resolve();
    });
    server.once("error", reject);
    server.once("exit", (code) => reject(new Error(`Redis exited ${code}`)));
  });
  client = new Redis(`redis://127.0.0.1:${port}`);
  installFetch();
});

test.after(async () => {
  global.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  client?.disconnect();
  server?.kill("SIGTERM");
});

test("resyncToGatewaySpend preserves direct-Anthropic spend older than 15 minutes when Gateway reports $0", async () => {
  await resetTeam();
  const prefix = monthPrefix();
  const middleware = sharedAllowance.createSharedAllowanceMiddleware({
    allowanceUsd: CAP_USD,
    gatewayApiKey: MANAGED_KEY,
    fundingSource: "managed",
    modelSlug: "test/model",
    isDirectAnthropic: () => true,
  });

  for (let call = 0; call < 5; call += 1) {
    await middleware.wrapGenerate({
      params: directParams(),
      model: {},
      doStream: async () => { throw new Error("unused"); },
      doGenerate: async () => ({
        content: [],
        usage: { inputTokens: { total: 0 }, outputTokens: { total: 20_000 } },
      }),
    });
  }

  assert.equal(await client.get(`${prefix}:committed`), String(CAP_MICRO_USD));
  assert.equal(await client.get(`${prefix}:direct-anthropic`), String(CAP_MICRO_USD));
  await client.set(`${prefix}:recent-settled-since`, String(Date.now() - JOURNAL_OLD_ENOUGH_MS));
  await client.del(`${prefix}:recent-settled`);

  gatewayState.monthSpendUsd = 0;
  await assert.rejects(
    middleware.wrapGenerate({
      params: directParams(),
      model: {},
      doStream: async () => { throw new Error("unused"); },
      doGenerate: async () => ({
        content: [],
        usage: { inputTokens: { total: 0 }, outputTokens: { total: 1 } },
      }),
    }),
    (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError,
  );
  assert.equal(gatewayState.reportCalls, 1);
  assert.equal(await client.get(`${prefix}:committed`), String(CAP_MICRO_USD));
});

test("plan resync preserves direct-Anthropic spend older than 15 minutes while still reclaiming Gateway overcounts", async () => {
  await resetTeam();
  const prefix = monthPrefix();
  const policy = { mode: "plan", monthlyUsd: CAP_USD, dailyUsd: null, demoGlobal: false };

  const directReservation = await sharedAllowance.reservePlanAllowance({
    teamId: TEAM,
    policy,
    gatewayApiKey: MANAGED_KEY,
    fundingSource: "managed",
    amountUsd: 2,
    userId: 985,
  });
  await sharedAllowance.settlePlanAllowance(directReservation, 2, "finish", true);

  await client.set(`${prefix}:committed`, String(CAP_MICRO_USD));
  await client.set(`${prefix}:recent-settled-since`, String(Date.now() - JOURNAL_OLD_ENOUGH_MS));
  await client.set(`${prefix}:system:recent-settled-since`, String(Date.now() - JOURNAL_OLD_ENOUGH_MS));
  gatewayState.monthSpendUsd = 1;

  const admitted = await sharedAllowance.reservePlanAllowance({
    teamId: TEAM,
    policy,
    gatewayApiKey: MANAGED_KEY,
    fundingSource: "managed",
    amountUsd: 0.5,
    userId: 985,
  });
  assert.equal(gatewayState.reportCalls, 2);
  assert.equal(await client.get(`${prefix}:committed`), "3000000");
  await sharedAllowance.settlePlanAllowance(admitted, 0.5, "finish", true);

  await assert.rejects(
    sharedAllowance.reservePlanAllowance({
      teamId: TEAM,
      policy,
      gatewayApiKey: MANAGED_KEY,
      fundingSource: "managed",
      amountUsd: 1.6,
      userId: 985,
    }),
    (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError && error.reason === "month",
  );
});

test("billed accounting includes direct-Anthropic settled spend in monthly caps and snapshots", async () => {
  await resetTeam();
  billedEnabled = true;
  const month = aiAllowancePeriod();
  const policy = { mode: "plan", monthlyUsd: 1, dailyUsd: null, demoGlobal: false };
  const middleware = sharedAllowance.createSharedAllowanceMiddleware({
    allowanceUsd: 1,
    gatewayApiKey: MANAGED_KEY,
    fundingSource: "managed",
    modelSlug: "test/model",
    resolvePolicy: async () => policy,
    isDirectAnthropic: () => true,
  });

  gatewayState.monthSpendUsd = 0;
  await middleware.wrapGenerate({
    params: directParams(),
    model: {},
    doStream: async () => { throw new Error("unused"); },
    doGenerate: async () => ({
      content: [],
      usage: { inputTokens: { total: 0 }, outputTokens: { total: 18_000 } },
    }),
  });

  const funding = await sharedAllowance.resolveBilledFunding({
    teamId: TEAM,
    gatewayApiKey: MANAGED_KEY,
    fundingSource: "managed",
  });
  const source = await sharedAllowance.effectiveAccountingSource({
    teamId: TEAM,
    kind: "month",
    period: month.key,
    funding,
  });
  assert.equal(source.mode, "billed");
  assert.equal(source.total, 900_000);

  const snapshot = await sharedAllowance.teamAllowanceSnapshot(TEAM, 1, policy, {
    userId: 985,
    gatewayApiKey: MANAGED_KEY,
    fundingSource: "managed",
    billed: true,
  });
  assert.equal(snapshot.usedUsd, 0.9);

  await assert.rejects(
    sharedAllowance.reservePlanAllowance({
      teamId: TEAM,
      policy,
      gatewayApiKey: MANAGED_KEY,
      fundingSource: "managed",
      amountUsd: 0.2,
      userId: 985,
      billed: true,
    }),
    (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError && error.reason === "month",
  );

  const withinCap = await sharedAllowance.reservePlanAllowance({
    teamId: TEAM,
    policy,
    gatewayApiKey: MANAGED_KEY,
    fundingSource: "managed",
    amountUsd: 0.05,
    userId: 985,
    billed: true,
  });
  await sharedAllowance.settlePlanAllowance(withinCap, 0, "finish", true);
});

test("billed accounting includes direct-Anthropic settled spend in daily caps and output clamping", async () => {
  await resetTeam();
  billedEnabled = true;
  const month = aiAllowancePeriod();
  const policy = { mode: "plan", monthlyUsd: 1, dailyUsd: 0.25, demoGlobal: false };
  gatewayState.monthSpendUsd = 0;
  gatewayState.daySpendUsd = 0;

  const first = await sharedAllowance.reservePlanAllowance({
    teamId: TEAM,
    policy,
    gatewayApiKey: MANAGED_KEY,
    fundingSource: "managed",
    amountUsd: 0.05,
    userId: 985,
    billed: true,
  });
  await sharedAllowance.settlePlanAllowance(first, 0.24, "finish", true);

  const funding = await sharedAllowance.resolveBilledFunding({
    teamId: TEAM,
    gatewayApiKey: MANAGED_KEY,
    fundingSource: "managed",
  });
  const daySource = await sharedAllowance.effectiveAccountingSource({
    teamId: TEAM,
    kind: "day",
    period: month.endDate,
    funding,
  });
  assert.equal(daySource.mode, "billed");
  assert.equal(daySource.total, 240_000);

  await assert.rejects(
    sharedAllowance.reservePlanAllowance({
      teamId: TEAM,
      policy,
      gatewayApiKey: MANAGED_KEY,
      fundingSource: "managed",
      amountUsd: 0.02,
      userId: 985,
      billed: true,
    }),
    (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError && error.reason === "day",
  );

  let generated = 0;
  const middleware = sharedAllowance.createSharedAllowanceMiddleware({
    allowanceUsd: 1,
    gatewayApiKey: MANAGED_KEY,
    fundingSource: "managed",
    modelSlug: "test/model",
    resolvePolicy: async () => policy,
    isDirectAnthropic: () => true,
  });
  await assert.rejects(
    middleware.wrapGenerate({
      params: { ...directParams(), maxOutputTokens: 16_000 },
      model: {},
      doStream: async () => { throw new Error("unused"); },
      doGenerate: async () => {
        generated += 1;
        return { content: [], usage: { inputTokens: { total: 0 }, outputTokens: { total: 1 } } };
      },
    }),
    (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError && error.reason === "day",
  );
  assert.equal(generated, 0);
});

test("direct Anthropic calls without a fallback gateway key still enforce per-team allowance middleware", async () => {
  await resetTeam("no-gw-team");
  gatewayFunding = undefined;
  process.env.NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  delete process.env.AI_GATEWAY_API_KEY;
  process.env.ANTHROPIC_API_KEY = PLATFORM_ANTHROPIC_KEY;
  process.env.ANTHROPIC_MONTHLY_CREDIT_USD = "200";

  const providerCalls = [];
  const pending = [];
  const makeModel = (providerName, apiKey) => (modelId) => ({
    specificationVersion: "v4",
    provider: providerName,
    modelId,
    supportedUrls: {},
    doGenerate: async (params) => {
      providerCalls.push({ provider: providerName, apiKey, modelId, params });
      return {
        content: [{ type: "text", text: `ok:${providerName}:${modelId}` }],
        usage: { inputTokens: { total: 0 }, outputTokens: { total: 80_000 } },
        finishReason: { unified: "stop" },
      };
    },
    doStream: async () => { throw new Error("unused"); },
  });
  const makeClient = (providerName) => ({ apiKey }) =>
    Object.assign(makeModel(providerName, apiKey), {
      chat: makeModel(providerName, apiKey),
      imageModel: makeModel(`${providerName}-image`, apiKey),
      tools: { webSearch_20250305: () => ({}), webSearch: () => ({}) },
    });

  const prisma = {
    team: {
      findUnique: async () => ({
        id: "no-gw-team",
        aiProviderSettings: {},
        compedUntil: null,
        compedPlan: null,
      }),
    },
    teamByokApiKey: {
      findFirst: async () => null,
      findUnique: async () => null,
    },
    agentByokApiKey: { findUnique: async () => null },
    aiUsage: {
      aggregate: async () => ({ _sum: { costUsd: 0 } }),
      create: async ({ data }) => data,
    },
  };

  const flags = stubFlags({
    "htpr-8049-always-use-this-key": false,
    "htpr-9861-internal-comp-anthropic-first": false,
    "htpr-7732-baseten-byok": false,
  });

  const aiFunding = loadModule("src/app/api/ai/_lib/aiFunding.ts", {
    "@ai-sdk/anthropic": { createAnthropic: makeClient("anthropic") },
    "@ai-sdk/openai": { createOpenAI: makeClient("openai") },
    "@openrouter/ai-sdk-provider": { createOpenRouter: makeClient("openrouter") },
    ai: { ...ai, createGateway: makeClient("gateway") },
    "@/lib/prisma": { default: prisma },
    "@/lib/redis": { getRedis: async () => client },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/lib/flags": flags,
    "@/lib/aiProviders": providers,
  });

  const planGate = {
    backgroundClaudeModelEnabled: async () => false,
    haiku55ModelEnabled: async () => true,
    storePlanIdForProject: async () => "Pro",
  };

  const modelProvider = loadModule("src/app/api/ai/_lib/modelProvider.ts", {
    "@/lib/net/fetchWithoutBrotli": { fetchWithoutBrotli: async () => { throw new Error("no network"); } },
    "@vercel/functions": { waitUntil: (promise) => pending.push(promise) },
    "./aiUsage": { logAiUsage: async () => {} },
    "@/lib/ai/prompts/registry": { identifyPrompt: () => ({ promptId: "fixture", promptVersion: "1" }) },
    "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async () => {} },
    "@/lib/errors/reportError": { reportError: async () => {} },
    ai,
    "@/app/api/ai/_lib/aiFunding": aiFunding,
    "@/app/api/ai/_lib/sharedAllowance": sharedAllowance,
    "@/app/api/ai/_lib/teamProviderGuard": { createTeamProviderGuardMiddleware: () => ({ specificationVersion: "v4" }) },
    "./planAllowancePolicy": {
      resolveTeamAllowancePolicy: async () => ({ mode: "plan", monthlyUsd: 0.05, dailyUsd: null, demoGlobal: false }),
      freeAutomaticAiLimitsEnabled: async () => false,
    },
    "@/lib/aiModelOptions": catalog,
    "@/lib/aiProviders": providers,
    "@/lib/aiAllowancePolicy": policyLib,
    "@/lib/aiUsageClassification": loadModule("src/lib/aiUsageClassification.ts"),
    "@/lib/ai/customEndpoint": loadModule("src/lib/ai/customEndpoint.ts"),
    "@/app/api/ai/_lib/planGate": planGate,
  });

  const byokKeys = loadModule("src/app/api/ai/_lib/byokKeys.ts", {
    ai,
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": flags,
    "@/lib/ai/forcedTeamKey": forcedTeamKey,
    "@/lib/ai/modelFundingGuard": { fallbackRunsOnOurOwnGatewayKey: () => false },
    "@/lib/crypto/byokCipher": { decryptByokSecret: (value) => value },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/app/api/ai/_lib/modelProvider": modelProvider,
    "@/lib/aiModelOptions": catalog,
    "@/lib/aiProviders": providers,
    "@/lib/ai/customEndpoint": loadModule("src/lib/ai/customEndpoint.ts"),
    "@/app/api/ai/_lib/autoModel": autoModel,
    "@/app/api/ai/_lib/aiFunding": aiFunding,
    "@/app/api/ai/_lib/managedGatewayKeys": { MANAGED_TEAM_GATEWAY_PROVIDER: "managed_gateway" },
    "@/app/api/ai/_lib/planGate": planGate,
    "@/app/api/ai/chat/stream/modelFallback": fallbackLib,
  });

  const haikuPick = catalog.getAiModelOptionById("claude-haiku-5-5", true);
  const credential = await byokKeys.getByokOrTeamGatewayApiKeyForModelOption(haikuPick, [], {
    trustedTeamId: "no-gw-team",
    userId: 985,
  });

  assert.equal(aiFunding.isPlatformAnthropicCredential(credential), true);
  assert.equal(credential.fallbackGatewayApiKey, undefined);
  assert.equal(credential.gatewayFundingSource, "managed");

  const model = modelProvider.resolveAiModel(haikuPick.source, haikuPick.model, credential, haikuPick);
  const providerOptions = modelProvider.providerOptionsForAiModel(model, "chat", {
    teamId: "no-gw-team",
    projectId: 15,
    userId: 985,
  });

  const first = await model.doGenerate({ prompt: [], providerOptions });
  assert.match(first.content[0].text, /^ok:anthropic:/);
  assert.equal(providerCalls.length, 1);
  assert.equal(gatewayState.reportCalls, 0);

  await assert.rejects(
    model.doGenerate({ prompt: [], providerOptions }),
    (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError,
  );
  assert.equal(providerCalls.length, 1);
  assert.equal(gatewayState.reportCalls, 0);
  await Promise.all(pending);
});

test("direct Anthropic fallback to Gateway does not credit direct-Anthropic spend ledger", async () => {
  await resetTeam("fallback-team");
  process.env.NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  process.env.ANTHROPIC_API_KEY = PLATFORM_ANTHROPIC_KEY;
  process.env.ANTHROPIC_MONTHLY_CREDIT_USD = "200";

  const pending = [];
  const makeModel = (providerName) => (modelId) => ({
    specificationVersion: "v4",
    provider: providerName,
    modelId,
    supportedUrls: {},
    doGenerate: async () => {
      if (providerName === "anthropic") {
        throw Object.assign(new Error("Anthropic 529 overloaded"), { statusCode: 529 });
      }
      return {
        content: [{ type: "text", text: `ok:${providerName}:${modelId}` }],
        usage: { inputTokens: { total: 0 }, outputTokens: { total: 20_000 } },
        finishReason: { unified: "stop" },
      };
    },
    doStream: async () => { throw new Error("unused"); },
  });
  const makeClient = (providerName) => ({ apiKey }) =>
    Object.assign(makeModel(providerName, apiKey), {
      chat: makeModel(providerName, apiKey),
      imageModel: makeModel(`${providerName}-image`, apiKey),
      tools: { webSearch_20250305: () => ({}), webSearch: () => ({}) },
    });

  const flags = stubFlags({
    "htpr-8049-always-use-this-key": false,
  });
  const aiFunding = loadModule("src/app/api/ai/_lib/aiFunding.ts", {
    "@ai-sdk/anthropic": { createAnthropic: makeClient("anthropic") },
    "@ai-sdk/openai": { createOpenAI: makeClient("openai") },
    "@openrouter/ai-sdk-provider": { createOpenRouter: makeClient("openrouter") },
    ai: { ...ai, createGateway: makeClient("gateway") },
    "@/lib/prisma": { default: { aiUsage: { aggregate: async () => ({ _sum: { costUsd: 0 } }) } } },
    "@/lib/redis": { getRedis: async () => client },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/lib/flags": flags,
    "@/lib/aiProviders": providers,
  });

  const modelProvider = loadModule("src/app/api/ai/_lib/modelProvider.ts", {
    "@/lib/net/fetchWithoutBrotli": { fetchWithoutBrotli: async () => { throw new Error("no network"); } },
    "@vercel/functions": { waitUntil: (promise) => pending.push(promise) },
    "./aiUsage": { logAiUsage: async () => {} },
    "@/lib/ai/prompts/registry": { identifyPrompt: () => ({ promptId: "fixture", promptVersion: "1" }) },
    "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async () => {} },
    "@/lib/errors/reportError": { reportError: async () => {} },
    ai,
    "@/app/api/ai/_lib/aiFunding": aiFunding,
    "@/app/api/ai/_lib/sharedAllowance": sharedAllowance,
    "@/app/api/ai/_lib/teamProviderGuard": { createTeamProviderGuardMiddleware: () => ({ specificationVersion: "v4" }) },
    "./planAllowancePolicy": {
      resolveTeamAllowancePolicy: async () => ({ mode: "plan", monthlyUsd: 5, dailyUsd: null, demoGlobal: false }),
      freeAutomaticAiLimitsEnabled: async () => false,
    },
    "@/lib/aiModelOptions": catalog,
    "@/lib/aiProviders": providers,
    "@/lib/aiAllowancePolicy": policyLib,
    "@/lib/aiUsageClassification": loadModule("src/lib/aiUsageClassification.ts"),
    "@/lib/ai/customEndpoint": loadModule("src/lib/ai/customEndpoint.ts"),
    "@/app/api/ai/_lib/planGate": {
      backgroundClaudeModelEnabled: async () => false,
      haiku55ModelEnabled: async () => true,
      storePlanIdForProject: async () => "Pro",
    },
  });

  modelProvider.registerManagedGatewayKey(MANAGED_KEY);
  const haikuPick = catalog.getAiModelOptionById("claude-haiku-5-5", true);
  const model = modelProvider.resolveAiModel(
    haikuPick.source,
    haikuPick.model,
    {
      kind: "platform-anthropic",
      apiKey: PLATFORM_ANTHROPIC_KEY,
      fallbackGatewayApiKey: MANAGED_KEY,
      gatewayFundingSource: "managed",
      anthropicSpentUsd: 0,
      anthropicLimitUsd: 200,
      month: aiAllowancePeriod().key,
    },
    haikuPick,
  );
  const providerOptions = modelProvider.providerOptionsForAiModel(model, "chat", {
    teamId: "fallback-team",
    projectId: 15,
    userId: 985,
  });

  const result = await model.doGenerate({ prompt: [], providerOptions });
  assert.match(result.content[0].text, /^ok:gateway:/);
  const prefix = monthPrefix("fallback-team");
  assert.equal(await client.get(`${prefix}:direct-anthropic`), null);
  assert.equal(await client.get(`${prefix}:committed`), "10000");
  await Promise.all(pending);
});
