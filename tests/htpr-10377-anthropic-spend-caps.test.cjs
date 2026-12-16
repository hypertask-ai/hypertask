const test = require("node:test"), assert = require("node:assert/strict"), { createServer } = require("node:net"), { spawn, spawnSync } = require("node:child_process"), ai = require("ai"), Redis = require("ioredis");
const { stubFlags } = require("./helpers/flags.cjs"), { loadModule } = require("./helpers/loadModule.cjs");
const TEAM = "htpr-10377-team", CAP_USD = 5, CAP_MICRO_USD = 5_000_000, MANAGED_KEY = "vck_fixture_managed_10377", PLATFORM_ANTHROPIC_KEY = "sk-ant-platform-10377", JOURNAL_OLD_ENOUGH_MS = 26 * 60 * 1000;
let server, client, billedEnabled = false, gatewayFunding, gatewayState;
const originalFetch = global.fetch, originalEnv = Object.fromEntries(["NODE_ENV", "VERCEL_ENV", "AI_GATEWAY_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_MONTHLY_CREDIT_USD"].map((key) => [key, process.env[key]]));
function installFetch() {
  global.fetch = async (url) => {
    const value = String(url); if (value.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "test/model", pricing: { input: "0", output: "0.00005" } }, { id: "anthropic/claude-sonnet-5.5", pricing: { input: "0.000003", output: "0.000015" } }] }));
    if (!value.includes("/report?")) throw new Error(`Unexpected fetch ${value}`); gatewayState.reportCalls += 1;
    const query = new URL(value).searchParams, isDay = query.get("start_date") === query.get("end_date"), total = isDay ? gatewayState.daySpendUsd : gatewayState.monthSpendUsd;
    const results = total === 0 && gatewayState.systemSpendUsd === 0 ? [] : [{ tag: query.get("tags"), total_cost: total }, ...(gatewayState.systemSpendUsd > 0 && !isDay ? [{ tag: "included-with-hypertask", total_cost: gatewayState.systemSpendUsd }] : [])];
    return new Response(JSON.stringify({ results }));
  };
}
const allowanceFlags = stubFlags({ "htpr-7692-allowance-drift-check": false, "htpr-7692-billed-cost": () => billedEnabled });
const sharedAllowance = loadModule("src/app/api/ai/_lib/sharedAllowance.ts", { "@/lib/redis": { getRedis: async () => client }, "@/lib/flags": allowanceFlags, "@/app/api/ai/_lib/byokKeys": { getTeamGatewayFunding: async () => gatewayFunding }, "@/lib/errors/reportError": { reportError: async () => {} } });
const policyLib = loadModule("src/lib/aiAllowancePolicy.ts"), { aiAllowancePeriod } = policyLib;
const catalog = loadModule("src/lib/aiModelOptions.ts"), providers = loadModule("src/lib/aiProviders.ts"), fallbackLib = loadModule("src/app/api/ai/chat/stream/modelFallback.ts"), forcedTeamKey = loadModule("src/lib/ai/forcedTeamKey.ts"), autoModel = loadModule("src/app/api/ai/_lib/autoModel.ts"), usageClassification = loadModule("src/lib/aiUsageClassification.ts"), customEndpoint = loadModule("src/lib/ai/customEndpoint.ts");
const monthPrefix = (teamId = TEAM) => `ai-allowance:${aiAllowancePeriod().key}:${teamId}`;
async function resetTeam(teamId = TEAM) {
  await client.flushall(); sharedAllowance.resetGatewayPricingCacheForTests(); billedEnabled = false;
  const prefix = monthPrefix(teamId); gatewayFunding = { source: "managed", apiKey: MANAGED_KEY, managedKeyId: "managed-row-10377", managedKeyUpdatedAt: "2026-10-01T00:00:00Z" }; gatewayState = { reportCalls: 0, monthSpendUsd: 0, daySpendUsd: 0, systemSpendUsd: 0 };
  await client.mset(`${prefix}:system-split-v1`, String(Date.now()), `${prefix}:legacy-reconcile-complete`, "1", `${prefix}:committed`, "0", `${prefix}:system:committed`, "0");
}
const directParams = (teamId = TEAM, maxOutputTokens = 1) => ({ prompt: [], maxOutputTokens, providerOptions: { gateway: { tags: [`team:${teamId}`, "user:985"] } } });
const allowanceMiddleware = (extra = {}) => sharedAllowance.createSharedAllowanceMiddleware({ allowanceUsd: CAP_USD, gatewayApiKey: MANAGED_KEY, fundingSource: "managed", modelSlug: "test/model", isDirectAnthropic: () => true, ...extra });
function generate(middleware, { teamId = TEAM, tokens = 1, maxOutputTokens = 1, doGenerate } = {}) {
  return middleware.wrapGenerate({ params: directParams(teamId, maxOutputTokens), model: {}, doStream: async () => { throw new Error("unused"); }, doGenerate: doGenerate ?? (async () => ({ content: [], usage: { inputTokens: { total: 0 }, outputTokens: { total: tokens } } })) });
}
test.before(async () => {
  const port = await new Promise((resolve) => { const probe = createServer(); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
  const args = ["--bind", "127.0.0.1", "--port", String(port), "--save", "", "--appendonly", "no"];
  server = spawnSync("redis-server", ["--version"]).status === 0 ? spawn("redis-server", args) : spawn("docker", ["run", "--rm", "--network", "host", "ghcr.io/hypertask-ai/ci-redis:7-alpine@sha256:ff02b58f971e7d7d156a1267e283fcbbeee91773b6aa36c49dac28ecfe28eadf", "redis-server", ...args]);
  await new Promise((resolve, reject) => { let out = ""; server.stdout.on("data", (chunk) => { out += chunk; if (out.includes("Ready to accept connections")) resolve(); }); server.once("error", reject); server.once("exit", (code) => reject(new Error(`Redis exited ${code}`))); });
  client = new Redis(`redis://127.0.0.1:${port}`); installFetch();
});
test.after(async () => {
  global.fetch = originalFetch; for (const [key, value] of Object.entries(originalEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } client?.disconnect(); server?.kill("SIGTERM");
});
test("direct-Anthropic ledger survives $0 Gateway resync and plan overcount reclaim", async () => {
  await resetTeam(); const prefix = monthPrefix(), mw = allowanceMiddleware();
  for (let call = 0; call < 5; call += 1) await generate(mw, { tokens: 20_000 }); assert.equal(await client.get(`${prefix}:committed`), String(CAP_MICRO_USD)); assert.equal(await client.get(`${prefix}:direct-anthropic`), String(CAP_MICRO_USD));
  await client.set(`${prefix}:recent-settled-since`, String(Date.now() - JOURNAL_OLD_ENOUGH_MS)); await client.del(`${prefix}:recent-settled`); gatewayState.monthSpendUsd = 0;
  await assert.rejects(generate(mw, { tokens: 1 }), (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError); assert.equal(gatewayState.reportCalls, 1); assert.equal(await client.get(`${prefix}:committed`), String(CAP_MICRO_USD));
  await resetTeam(); const policy = { mode: "plan", monthlyUsd: CAP_USD, dailyUsd: null, demoGlobal: false }, reserve = (amountUsd) => sharedAllowance.reservePlanAllowance({ teamId: TEAM, policy, gatewayApiKey: MANAGED_KEY, fundingSource: "managed", amountUsd, userId: 985 });
  await sharedAllowance.settlePlanAllowance(await reserve(2), 2, "finish", true);
  await client.set(`${prefix}:committed`, String(CAP_MICRO_USD)); await client.set(`${prefix}:recent-settled-since`, String(Date.now() - JOURNAL_OLD_ENOUGH_MS)); await client.set(`${prefix}:system:recent-settled-since`, String(Date.now() - JOURNAL_OLD_ENOUGH_MS));
  gatewayState.monthSpendUsd = 1; const admitted = await reserve(0.5); assert.equal(gatewayState.reportCalls, 2); assert.equal(await client.get(`${prefix}:committed`), "3000000");
  await sharedAllowance.settlePlanAllowance(admitted, 0.5, "finish", true); await assert.rejects(reserve(1.6), (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError && error.reason === "month");
});
test("billed monthly and daily caps, snapshots and clamping include direct-Anthropic spend", async () => {
  await resetTeam(); billedEnabled = true; const monthly = { mode: "plan", monthlyUsd: 1, dailyUsd: null, demoGlobal: false };
  const mw = allowanceMiddleware({ allowanceUsd: 1, resolvePolicy: async () => monthly }); gatewayState.monthSpendUsd = 0; await generate(mw, { tokens: 18_000 });
  const funding = await sharedAllowance.resolveBilledFunding({ teamId: TEAM, gatewayApiKey: MANAGED_KEY, fundingSource: "managed" });
  const source = await sharedAllowance.effectiveAccountingSource({ teamId: TEAM, kind: "month", period: aiAllowancePeriod().key, funding }); assert.equal(source.mode, "billed"); assert.equal(source.total, 900_000);
  const snapshot = await sharedAllowance.teamAllowanceSnapshot(TEAM, 1, monthly, { userId: 985, gatewayApiKey: MANAGED_KEY, fundingSource: "managed", billed: true }); assert.equal(snapshot.usedUsd, 0.9);
  const monthlyReserve = (amountUsd) => sharedAllowance.reservePlanAllowance({ teamId: TEAM, policy: monthly, gatewayApiKey: MANAGED_KEY, fundingSource: "managed", amountUsd, userId: 985, billed: true });
  await assert.rejects(monthlyReserve(0.2), (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError && error.reason === "month"); await sharedAllowance.settlePlanAllowance(await monthlyReserve(0.05), 0, "finish", true);
  await resetTeam(); billedEnabled = true; const daily = { mode: "plan", monthlyUsd: 1, dailyUsd: 0.25, demoGlobal: false };
  const dailyReserve = (amountUsd) => sharedAllowance.reservePlanAllowance({ teamId: TEAM, policy: daily, gatewayApiKey: MANAGED_KEY, fundingSource: "managed", amountUsd, userId: 985, billed: true });
  await sharedAllowance.settlePlanAllowance(await dailyReserve(0.05), 0.24, "finish", true);
  const dayFunding = await sharedAllowance.resolveBilledFunding({ teamId: TEAM, gatewayApiKey: MANAGED_KEY, fundingSource: "managed" }), daySource = await sharedAllowance.effectiveAccountingSource({ teamId: TEAM, kind: "day", period: aiAllowancePeriod().endDate, funding: dayFunding });
  assert.equal(daySource.mode, "billed"); assert.equal(daySource.total, 240_000); await assert.rejects(dailyReserve(0.02), (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError && error.reason === "day");
  let generated = 0; const dailyMw = allowanceMiddleware({ allowanceUsd: 1, resolvePolicy: async () => daily });
  await assert.rejects(generate(dailyMw, { maxOutputTokens: 16_000, doGenerate: async () => { generated += 1; return { content: [], usage: { inputTokens: { total: 0 }, outputTokens: { total: 1 } } }; } }), (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError && error.reason === "day"); assert.equal(generated, 0);
});
function fakeSdk(provider, onGenerate) {
  return ({ apiKey }) => { const make = (modelId, modelProvider = provider) => ({ specificationVersion: "v4", provider: modelProvider, modelId, supportedUrls: {}, doGenerate: (args) => onGenerate(modelProvider, apiKey, modelId, args), doStream: async () => { throw new Error("unused"); } }); const model = (modelId) => make(modelId); return Object.assign(model, { chat: model, imageModel: (modelId) => make(modelId, `${provider}-image`), tools: { webSearch_20250305: () => ({}), webSearch: () => ({}) } }); };
}
const modelFlags = stubFlags({ "htpr-8049-always-use-this-key": false, "htpr-9861-internal-comp-anthropic-first": false, "htpr-7732-baseten-byok": false });
const prismaStub = { team: { findUnique: async () => ({ id: "no-gw-team", aiProviderSettings: {}, compedUntil: null, compedPlan: null }) }, teamByokApiKey: { findFirst: async () => null, findUnique: async () => null }, agentByokApiKey: { findUnique: async () => null }, aiUsage: { aggregate: async () => ({ _sum: { costUsd: 0 } }), create: async ({ data }) => data } };
const coreStubs = { ai, "@/lib/prisma": { default: prismaStub }, "@/lib/flags": modelFlags, "@/lib/ai/forcedTeamKey": forcedTeamKey, "@/lib/aiModelOptions": catalog, "@/lib/aiProviders": providers, "@/lib/ai/customEndpoint": customEndpoint, "@/lib/ai/modelFundingGuard": { fallbackRunsOnOurOwnGatewayKey: () => false }, "@/lib/crypto/byokCipher": { decryptByokSecret: (value) => value }, "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) } };
function loadStack({ monthlyUsd, onGenerate, pending }) {
  const planGate = { backgroundClaudeModelEnabled: async () => false, haiku55ModelEnabled: async () => true, storePlanIdForProject: async () => "Pro" };
  const aiFunding = loadModule("src/app/api/ai/_lib/aiFunding.ts", { ...coreStubs, "@ai-sdk/anthropic": { createAnthropic: fakeSdk("anthropic", onGenerate) }, "@ai-sdk/openai": { createOpenAI: fakeSdk("openai", onGenerate) }, "@openrouter/ai-sdk-provider": { createOpenRouter: fakeSdk("openrouter", onGenerate) }, ai: { ...ai, createGateway: fakeSdk("gateway", onGenerate) }, "@/lib/redis": { getRedis: async () => client }, "@/lib/errors/reportError": { reportError: async () => {} } });
  const modelProvider = loadModule("src/app/api/ai/_lib/modelProvider.ts", { ...coreStubs, "@/lib/net/fetchWithoutBrotli": { fetchWithoutBrotli: async () => { throw new Error("no network"); } }, "@vercel/functions": { waitUntil: (promise) => pending.push(promise) }, "./aiUsage": { logAiUsage: async () => {} }, "@/lib/ai/prompts/registry": { identifyPrompt: () => ({ promptId: "fixture", promptVersion: "1" }) }, "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async () => {} }, "@/lib/errors/reportError": { reportError: async () => {} }, "@/app/api/ai/_lib/aiFunding": aiFunding, "@/app/api/ai/_lib/sharedAllowance": sharedAllowance, "@/app/api/ai/_lib/teamProviderGuard": { createTeamProviderGuardMiddleware: () => ({ specificationVersion: "v4" }) }, "./planAllowancePolicy": { resolveTeamAllowancePolicy: async () => ({ mode: "plan", monthlyUsd, dailyUsd: null, demoGlobal: false }), freeAutomaticAiLimitsEnabled: async () => false }, "@/lib/aiAllowancePolicy": policyLib, "@/lib/aiUsageClassification": usageClassification, "@/app/api/ai/_lib/planGate": planGate });
  return { aiFunding, modelProvider, planGate };
}
const directAnthropicOk = (provider, modelId, tokens = 80_000) => ({ content: [{ type: "text", text: `ok:${provider}:${modelId}` }], usage: { inputTokens: { total: 0 }, outputTokens: { total: tokens } }, finishReason: { unified: "stop" } });
test("no-gateway-key direct Anthropic calls infer funding source and enforce caps without Gateway HTTP", async () => {
  await resetTeam("no-gw-team"); gatewayFunding = undefined; Object.assign(process.env, { NODE_ENV: "production", VERCEL_ENV: "production", ANTHROPIC_API_KEY: PLATFORM_ANTHROPIC_KEY, ANTHROPIC_MONTHLY_CREDIT_USD: "200" }); delete process.env.AI_GATEWAY_API_KEY;
  const providerCalls = [], pending = [];
  const { aiFunding, modelProvider, planGate } = loadStack({ monthlyUsd: 0.05, pending, onGenerate: async (provider, apiKey, modelId, params) => { providerCalls.push({ provider, apiKey, modelId, params }); return directAnthropicOk(provider, modelId); } });
  const byokKeys = loadModule("src/app/api/ai/_lib/byokKeys.ts", { ...coreStubs, "@/app/api/ai/_lib/modelProvider": modelProvider, "@/app/api/ai/_lib/autoModel": autoModel, "@/app/api/ai/_lib/aiFunding": aiFunding, "@/app/api/ai/_lib/managedGatewayKeys": { MANAGED_TEAM_GATEWAY_PROVIDER: "managed_gateway" }, "@/app/api/ai/_lib/planGate": planGate, "@/app/api/ai/chat/stream/modelFallback": fallbackLib });
  const haikuPick = catalog.getAiModelOptionById("claude-haiku-5-5", true), credential = await byokKeys.getByokOrTeamGatewayApiKeyForModelOption(haikuPick, [], { trustedTeamId: "no-gw-team", userId: 985 });
  assert.equal(aiFunding.isPlatformAnthropicCredential(credential), true); assert.equal(credential.fallbackGatewayApiKey, undefined); assert.equal(credential.gatewayFundingSource, "managed");
  const model = modelProvider.resolveAiModel(haikuPick.source, haikuPick.model, credential, haikuPick), providerOptions = modelProvider.providerOptionsForAiModel(model, "chat", { teamId: "no-gw-team", projectId: 15, userId: 985 });
  const first = await model.doGenerate({ prompt: [], providerOptions }); assert.match(first.content[0].text, /^ok:anthropic:/); assert.equal(providerCalls.length, 1); assert.equal(gatewayState.reportCalls, 0);
  await assert.rejects(model.doGenerate({ prompt: [], providerOptions }), (error) => error instanceof sharedAllowance.SharedAiAllowanceExceededError); assert.equal(providerCalls.length, 1); assert.equal(gatewayState.reportCalls, 0); await Promise.all(pending);
});
test("direct Anthropic fallback to Gateway does not credit direct-Anthropic spend ledger", async () => {
  await resetTeam("fallback-team"); Object.assign(process.env, { NODE_ENV: "production", VERCEL_ENV: "production", ANTHROPIC_API_KEY: PLATFORM_ANTHROPIC_KEY, ANTHROPIC_MONTHLY_CREDIT_USD: "200" });
  const pending = [], { modelProvider } = loadStack({ monthlyUsd: 5, pending, onGenerate: async (provider, apiKey, modelId) => { if (provider === "anthropic") throw Object.assign(new Error("Anthropic 529 overloaded"), { statusCode: 529 }); return directAnthropicOk(provider, modelId, 20_000); } });
  modelProvider.registerManagedGatewayKey(MANAGED_KEY); const haikuPick = catalog.getAiModelOptionById("claude-haiku-5-5", true);
  const model = modelProvider.resolveAiModel(haikuPick.source, haikuPick.model, { kind: "platform-anthropic", apiKey: PLATFORM_ANTHROPIC_KEY, fallbackGatewayApiKey: MANAGED_KEY, gatewayFundingSource: "managed", anthropicSpentUsd: 0, anthropicLimitUsd: 200, month: aiAllowancePeriod().key }, haikuPick);
  const providerOptions = modelProvider.providerOptionsForAiModel(model, "chat", { teamId: "fallback-team", projectId: 15, userId: 985 }), result = await model.doGenerate({ prompt: [], providerOptions }); assert.match(result.content[0].text, /^ok:gateway:/);
  const prefix = monthPrefix("fallback-team"); assert.equal(await client.get(`${prefix}:direct-anthropic`), null); assert.equal(await client.get(`${prefix}:committed`), "10000"); await Promise.all(pending);
});
