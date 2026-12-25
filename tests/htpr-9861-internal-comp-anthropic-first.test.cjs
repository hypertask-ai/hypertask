const assert = require("node:assert/strict");
const test = require("node:test");
const ai = require("ai");
const { loadModule } = require("./helpers/loadModule.cjs");

const INTERNAL_TEAM = "08f79efd-770e-4e32-9728-65e6d29ec893";
const CUSTOMER_TEAM = "customer-team-1";
const DEEPSEEK_KEY = "sk-deepseek-leftover-fixture";
const CLAUDE_KEY = "sk-ant-leftover-fixture";
const CUSTOMER_GATEWAY_KEY = "vck_leftover_customer_gateway_fixture";
const PLATFORM_ANTHROPIC_KEY = "sk-ant-platform-fixture";

const catalog = loadModule("src/lib/aiModelOptions.ts");
const providers = loadModule("src/lib/aiProviders.ts");

const ENV_KEYS = ["ANTHROPIC_API_KEY", "ANTHROPIC_MONTHLY_CREDIT_USD", "AI_GATEWAY_API_KEY"];

function harness(t, { teamId, flagOn, byokRows, forcedProvider = null, anthropicKey = PLATFORM_ANTHROPIC_KEY, credit = "200" }) {
  const saved = ENV_KEYS.map((key) => [key, process.env[key]]);
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  if (anthropicKey) process.env.ANTHROPIC_API_KEY = anthropicKey;
  else delete process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_MONTHLY_CREDIT_USD = credit;
  process.env.AI_GATEWAY_API_KEY = "vck_shared_fixture";
  const flags = {
    isFeatureEnabled: async (key) => ({
      "htpr-9861-internal-comp-anthropic-first": flagOn,
      "htpr-8049-always-use-this-key": Boolean(forcedProvider),
    })[key] ?? false,
  };
  const prisma = {
    team: { findUnique: async () => ({ id: teamId, aiProviderSettings: {}, compedUntil: null, compedPlan: null }) },
    teamByokApiKey: {
      findFirst: async ({ where }) => (where?.alwaysUse && forcedProvider ? { provider: forcedProvider } : null),
      findUnique: async ({ where }) => {
        const ciphertext = byokRows[where.teamId_provider.provider];
        return ciphertext ? { id: "row", updatedAt: new Date(), enabled: true, ciphertext, team: { aiProviderSettings: {} } } : null;
      },
    },
    agentByokApiKey: { findUnique: async () => null },
    aiUsage: { aggregate: async () => ({ _sum: { costUsd: 0 } }) },
  };
  const aiFunding = loadModule("src/app/api/ai/_lib/aiFunding.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/redis": { getRedis: async () => ({ get: async () => null, set: async () => "OK", incrby: async () => 0, expire: async () => 1 }) },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/lib/flags": flags,
    "@/lib/aiProviders": providers,
  });
  const auto = loadModule("src/app/api/ai/_lib/autoModel.ts", { "@/app/api/ai/_lib/aiFunding": aiFunding });
  const byokKeys = loadModule("src/app/api/ai/_lib/byokKeys.ts", {
    ai,
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": flags,
    "@/lib/ai/modelFundingGuard": { fallbackRunsOnOurOwnGatewayKey: () => false },
    "@/lib/crypto/byokCipher": { decryptByokSecret: (value) => value },
    "@/app/api/ai/_lib/modelProvider": { ...aiFunding, registerManagedGatewayKey: () => {}, gatewayFundingSourceForApiKey: () => undefined },
    "@/lib/aiModelOptions": catalog,
    "@/lib/aiProviders": providers,
    "@/app/api/ai/_lib/autoModel": auto,
    "@/app/api/ai/_lib/aiFunding": aiFunding,
    "@/app/api/ai/_lib/managedGatewayKeys": { MANAGED_TEAM_GATEWAY_PROVIDER: "managed_gateway" },
    "@/app/api/ai/_lib/planGate": { backgroundClaudeModelEnabled: async () => false, haiku55ModelEnabled: async () => true, storePlanIdForProject: async () => "Pro" },
    "@/app/api/ai/chat/stream/modelFallback": { previousModelForFailedStream: () => null },
  });
  const lookup = { trustedTeamId: teamId, userId: 985 };
  const haiku = catalog.getAiModelOptionById("claude-haiku-5-5", true);
  return {
    aiFunding,
    defaultByok: async () => (await byokKeys.getAiDefaultModelContext(lookup, true, "Pro")).byok,
    autoFunding: () => byokKeys.resolveAutoFundingContext(lookup, "Pro", []),
    pick: (funding) => auto.pickAutoModelOption({ feature: "taskWriter", settings: {}, plan: "Pro", ...funding }),
    claudeKey: () => byokKeys.getByokOrTeamGatewayApiKey("claude", [], lookup),
    haikuKey: () => byokKeys.getByokOrTeamGatewayApiKeyForModelOption(haiku, [], lookup),
    decision: () => byokKeys.resolveAiFundingForRequest({ provider: "claude", modelOption: haiku, lookup }),
  };
}

test("internal comped team with the flag on burns the gifted Anthropic credit before leftover keys", async (t) => {
  const h = harness(t, { teamId: INTERNAL_TEAM, flagOn: true, byokRows: { deepseek: DEEPSEEK_KEY, claude: CLAUDE_KEY, gateway: CUSTOMER_GATEWAY_KEY } });
  const funding = await h.autoFunding();
  assert.deepEqual(funding, { payer: "hypertask", byokProviderFlags: [] });
  assert.equal(h.pick(funding).modelKey, "claude-haiku-5-5");
  for (const credential of [await h.claudeKey(), await h.haikuKey()]) {
    assert.equal(h.aiFunding.isPlatformAnthropicCredential(credential), true);
    assert.equal(credential.apiKey, PLATFORM_ANTHROPIC_KEY);
  }
  const decision = await h.decision();
  assert.equal(decision.route, "hypertask-anthropic");
  assert.equal(decision.payer, "hypertask");
  assert.equal(decision.credential.apiKey, PLATFORM_ANTHROPIC_KEY);
});

test("internal comped team Haiku shortcut in Task Writer and Chat skips leftover Claude and gateway keys", async (t) => {
  const h = harness(t, { teamId: INTERNAL_TEAM, flagOn: true, byokRows: { claude: CLAUDE_KEY, gateway: CUSTOMER_GATEWAY_KEY } });
  assert.equal(await h.defaultByok(), undefined);
  assert.equal((await h.haikuKey()).apiKey, PLATFORM_ANTHROPIC_KEY);
  const off = harness(t, { teamId: INTERNAL_TEAM, flagOn: false, byokRows: { claude: CLAUDE_KEY } });
  assert.deepEqual(await off.defaultByok(), { provider: "claude", credential: CLAUDE_KEY });
});

test("internal comped team with no platform Anthropic key keeps paying with its saved keys", async (t) => {
  const h = harness(t, { teamId: INTERNAL_TEAM, flagOn: true, byokRows: { deepseek: DEEPSEEK_KEY, claude: CLAUDE_KEY }, anthropicKey: null });
  const funding = await h.autoFunding();
  assert.equal(funding.payer, "customer");
  assert.ok(funding.byokProviderFlags.some((flag) => flag.provider === "deepseek" && flag.enabled));
  assert.deepEqual(await h.defaultByok(), { provider: "claude", credential: CLAUDE_KEY });
  assert.equal(await h.claudeKey(), CLAUDE_KEY);
});

test("internal comped team with a zero local credit estimate still uses gifted platform Anthropic", async (t) => {
  const h = harness(t, { teamId: INTERNAL_TEAM, flagOn: true, byokRows: { deepseek: DEEPSEEK_KEY, claude: CLAUDE_KEY }, credit: "0" });
  const funding = await h.autoFunding();
  assert.equal(funding.payer, "hypertask");
  const decision = await h.decision();
  assert.equal(decision.route, "hypertask-anthropic");
  assert.equal(decision.credential.apiKey, PLATFORM_ANTHROPIC_KEY);
  assert.equal((await h.haikuKey()).apiKey, PLATFORM_ANTHROPIC_KEY);
});

test("internal comped team returns to saved keys only after real Anthropic credit exhaustion", async (t) => {
  const h = harness(t, { teamId: INTERNAL_TEAM, flagOn: true, byokRows: { deepseek: DEEPSEEK_KEY, claude: CLAUDE_KEY } });
  await h.aiFunding.recordAnthropicCreditExhausted();
  const funding = await h.autoFunding();
  assert.equal(funding.payer, "customer");
  assert.ok(funding.byokProviderFlags.some((flag) => flag.provider === "deepseek" && flag.enabled));
  assert.deepEqual(await h.defaultByok(), { provider: "claude", credential: CLAUDE_KEY });
  assert.equal(await h.claudeKey(), CLAUDE_KEY);
});

test("internal comped team with the flag off keeps leftover keys first", async (t) => {
  const h = harness(t, { teamId: INTERNAL_TEAM, flagOn: false, byokRows: { deepseek: DEEPSEEK_KEY, claude: CLAUDE_KEY } });
  assert.equal((await h.autoFunding()).payer, "customer");
  assert.equal(await h.claudeKey(), CLAUDE_KEY);
  assert.equal((await h.decision()).route, "customer-byok");
});

test("customer teams with the flag on still pay with their own saved keys", async (t) => {
  const h = harness(t, { teamId: CUSTOMER_TEAM, flagOn: true, byokRows: { deepseek: DEEPSEEK_KEY, claude: CLAUDE_KEY } });
  const funding = await h.autoFunding();
  assert.equal(funding.payer, "customer");
  assert.ok(funding.byokProviderFlags.some((flag) => flag.provider === "deepseek" && flag.enabled));
  assert.equal(await h.claudeKey(), CLAUDE_KEY);
  assert.equal(await h.haikuKey(), CLAUDE_KEY);
  const decision = await h.decision();
  assert.equal(decision.route, "customer-byok");
  assert.equal(decision.credential, CLAUDE_KEY);
});

test("internal comped team with the flag on still honours an Always use key", async (t) => {
  const h = harness(t, { teamId: INTERNAL_TEAM, flagOn: true, forcedProvider: "claude", byokRows: { deepseek: DEEPSEEK_KEY, claude: CLAUDE_KEY } });
  assert.equal((await h.autoFunding()).payer, "customer");
  assert.equal(await h.claudeKey(), CLAUDE_KEY);
  const decision = await h.decision();
  assert.equal(decision.route, "customer-forced");
  assert.equal(decision.credential, CLAUDE_KEY);
});
