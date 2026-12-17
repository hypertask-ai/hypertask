const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const { HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG, HTPR_7732_BASETEN_BYOK_FLAG, HTPR_7939_GROK_GEMINI4_MODELS_FLAG } = loadModule("src/lib/flags/keys.ts");

const providers = loadModule("src/lib/aiProviders.ts");
const catalog = loadModule("src/lib/aiModelOptions.ts");

function overlapProbe(expected = 2) {
  let release;
  let started = 0;
  let timer;
  const gate = new Promise((resolve) => { release = resolve; });
  return async (name) => {
    started += 1;
    if (started === 1) timer = setTimeout(release, 250);
    if (started === expected) { clearTimeout(timer); release(); }
    await gate;
    return [name, started];
  };
}

function recorder() {
  const state = { status: 0, body: undefined };
  const res = { status(v) { state.status = v; return res; }, json(v) { state.body = v; return res; }, setHeader() {} };
  return { state, res };
}

function loadByok({ rows = {}, compEnabled = false, backgroundClaude = async () => false, planForProject = async () => "Pro", autoModel = async () => false } = {}) {
  const reads = [];
  const prisma = { default: {
    teamByokApiKey: {
      findFirst: async () => null,
      findUnique: async ({ where }) => {
        const provider = where.teamId_provider.provider;
        reads.push(provider);
        const ciphertext = rows[provider];
        return ciphertext ? { enabled: true, ciphertext, team: { aiProviderSettings: {} } } : null;
      },
    },
    team: {
      findUnique: async () => ({ id: "team", aiProviderSettings: {}, compedUntil: null, compedPlan: null }),
      findFirst: async () => ({ id: "team" }),
    },
    agentByokApiKey: { findUnique: async () => null },
  } };
  const api = loadModule("src/app/api/ai/_lib/byokKeys.ts", {
    "@/lib/prisma": prisma,
    "@/lib/flags": stubFlags({ [HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG]: false, [HTPR_7732_BASETEN_BYOK_FLAG]: false }),
    "@/lib/crypto/byokCipher": { decryptByokSecret: (value) => value },
    "@/app/api/ai/_lib/modelProvider": { isVercelAiGatewayKey: (key) => typeof key === "string" && key.startsWith("vck_"), registerManagedGatewayKey: () => {} },
    "@/lib/aiModelOptions": catalog,
    "@/lib/aiProviders": providers,
    "@/lib/ai/forcedTeamKey": loadModule("src/lib/ai/forcedTeamKey.ts"),
    "@/lib/ai/modelFundingGuard": { fallbackRunsOnOurOwnGatewayKey: () => false },
    "@/app/api/ai/_lib/managedGatewayKeys": { MANAGED_TEAM_GATEWAY_PROVIDER: "managed_gateway" },
    "@/app/api/ai/_lib/planGate": { backgroundClaudeModelEnabled: backgroundClaude, haiku55ModelEnabled: async () => true, storePlanIdForProject: planForProject },
    "@/app/api/ai/_lib/autoModel": { autoModelEnabled: autoModel },
    "@/app/api/ai/_lib/internalCompAnthropicFirst": { internalCompAnthropicFirstEnabled: async () => compEnabled },
    "@/app/api/ai/_lib/aiFunding": {
      getAnthropicMonthlyCreditState: async () => ({}),
      hypertaskGatewayFundingSourceForPlan: () => "managed",
      isCustomerPaidCredential: () => true,
      isPlatformAnthropicCredential: (credential) => Boolean(credential && credential.kind === "platform-anthropic"),
      platformAnthropicApiKey: () => "platform-key",
      resolveAiFundingTableDecision: () => ({}),
      resolveHypertaskAnthropicCredential: async ({ fallbackGatewayApiKey } = {}) => ({ route: "hypertask-anthropic", credential: { kind: "platform-anthropic", apiKey: "platform-key" }, anthropicCredit: {}, gatewayFundingSource: "managed", fallbackGatewayCredential: fallbackGatewayApiKey }),
    },
    "@/app/api/ai/chat/stream/modelFallback": { previousModelForFailedStream: () => null },
  }, { globals: { process: { env: {} } } });
  return { api, reads };
}

test("AI default context overlaps plan reads and shares provider lookups once", async () => {
  const probe = overlapProbe(3);
  const results = [];
  let planCalls = 0;
  const { api, reads } = loadByok({
    rows: { openai: "sk-openai", claude: "sk-claude", gateway: "sk-gateway", openrouter: "sk-openrouter" },
    backgroundClaude: async () => { results.push(await probe("background")); return false; },
    planForProject: async () => { if (++planCalls === 1) results.push(await probe("plan")); return "Pro"; },
    autoModel: async () => { results.push(await probe("auto")); return false; },
  });
  const context = await api.getAiDefaultModelContext({ trustedTeamId: "team", userId: 7 });
  assert.deepEqual(results.map(([, count]) => count), [3, 3, 3]);
  assert.equal(context.byok.provider, "claude");
  for (const provider of ["claude", "gateway", "openrouter"]) assert.equal(reads.filter((name) => name === provider).length, 1);
});

test("AI default context keeps provider precedence and comp credit suppression", async () => {
  const lookup = { trustedTeamId: "team", userId: 7 };
  for (const [rows, provider] of [
    [{ openai: "sk-openai", claude: "sk-claude", gateway: "sk-gateway", openrouter: "sk-openrouter" }, "claude"],
    [{ openai: "sk-openai", gateway: "sk-gateway", openrouter: "sk-openrouter" }, "gateway"],
    [{ openai: "sk-openai", openrouter: "sk-openrouter" }, "openrouter"],
  ]) {
    const { api } = loadByok({ rows });
    const context = await api.getAiDefaultModelContext(lookup, true);
    assert.equal(context.hasByok, true);
    assert.equal(context.byok.provider, provider);
  }
  const suppressed = await loadByok({ rows: { openai: "sk-openai", claude: "sk-claude" }, compEnabled: true }).api.getAiDefaultModelContext(lookup, true);
  assert.equal(suppressed.hasByok, false);
  assert.equal(suppressed.byok, undefined);
});

test("aiFeatureModels GET overlaps user and flag reads and custom endpoint with default context", async () => {
  const sessionProbe = overlapProbe(3);
  const contextProbe = overlapProbe(2);
  const userResults = [];
  const contextResults = [];
  const route = loadModule("src/pages/api/teams/aiFeatureModels.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/prisma": { default: { user: { findUnique: async () => { userResults.push(await sessionProbe("user")); return { id: 7, accountId: "acct" }; } } } },
    "@/lib/flags": stubFlags({ [HTPR_7939_GROK_GEMINI4_MODELS_FLAG]: async () => { userResults.push(await sessionProbe("flag")); return false; } }),
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => { userResults.push(await sessionProbe("haiku")); return true; } },
    "@/app/api/ai/_lib/byokKeys": {
      resolveTeamCustomEndpoint: async () => { contextResults.push(await contextProbe("endpoint")); return undefined; },
      getAiDefaultModelContext: async () => { contextResults.push(await contextProbe("context")); return { plan: "Pro" }; },
    },
    "@/utils/controllers/teams/getTeamAiSettingsForViewer": { getTeamAiSettingsForViewer: async () => ({ ok: true, settings: {} }) },
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": { updateTeamAiSettingsAtomically: async () => null },
    "@/utils/controllers/projects/getAllIncludes": {},
  });
  const { state, res } = recorder();
  await route.default({ method: "GET", headers: {}, query: { teamId: "team" } }, res);
  assert.equal(state.status, 200);
  assert.deepEqual(userResults.map(([, count]) => count), [3, 3, 3]);
  assert.deepEqual(contextResults.map(([, count]) => count), [2, 2]);
});

test("aiProviderSettings GET overlaps context and owner lookup for members", async () => {
  const probe = overlapProbe(2);
  const results = [];
  const fallback = { openaiOnlyDefaultEnabled: false, hasDirectOpenAiKey: false, hasClaudeRoute: false };
  const route = loadModule("src/pages/api/teams/aiProviderSettings.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/prisma": { default: { user: { findUnique: async () => ({ id: 7 }) } } },
    "@/utils/controllers/teams/getTeamAiSettingsForViewer": { getTeamAiSettingsForViewer: async () => ({ ok: true, settings: {}, canManage: false, ownerUserId: 99 }) },
    "@/utils/controllers/teams/assertTeamByokAccess": { teamOwnerName: async () => { results.push(await probe("owner")); return "Owner"; } },
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": { updateTeamAiSettingsAtomically: async () => null },
    "@/app/api/ai/_lib/byokKeys": { getOpenAiOnlyDefaultContext: async () => { results.push(await probe("context")); return fallback; } },
  });
  const { state, res } = recorder();
  await route.default({ method: "GET", headers: {}, query: { teamId: "team" } }, res);
  assert.equal(state.status, 200);
  assert.equal(state.body.ownerName, "Owner");
  assert.deepEqual(results.map(([, count]) => count), [2, 2]);
});
