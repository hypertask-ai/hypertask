const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const providers = loadModule("src/lib/aiProviders.ts");
const catalog = loadModule("src/lib/aiModelOptions.ts");
const customEndpoint = loadModule("src/lib/ai/customEndpoint.ts");
const fakeKey = "fake-baseten-team-secret";
const lookup = { trustedTeamId: "fixture-team", userId: 985 };
const modelKeys = ["deepseek-v4.1-flash", "deepseek-v4.1-flash-fast", "kimi-k3.1-pro", "glm-5.3-flash"];

function load(relativePath, stubs) {
  return loadModule(relativePath, stubs, {
    cache: new Map(),
    globals: { process: { env: { AI_GATEWAY_API_KEY: "vck_fake-shared" } } },
  });
}

function routingHarness({ gatewayKey } = {}) {
  const calls = { keys: [], decrypted: [] };
  const settings = {};
  const api = load("src/app/api/ai/_lib/byokKeys.ts", {
    ai: {},
    "@/lib/prisma": { default: {
      team: {
        findUnique: async () => ({ aiProviderSettings: settings }),
        findFirst: async () => ({ id: "fixture-team" }),
      },
      project: { findFirst: async () => ({ teamId: "fixture-team" }) },
      teamByokApiKey: { findFirst: async () => null, findUnique: async ({ where }) => {
        const { provider } = where.teamId_provider;
        calls.keys.push(provider);
        const ciphertext = { baseten: fakeKey, gateway: gatewayKey, managed_gateway: "vck_fake-managed" }[provider];
        return ciphertext ? { enabled: true, ciphertext, team: { aiProviderSettings: settings } } : null;
      } },
      agentByokApiKey: { findUnique: async () => null },
    } },
    "@/app/api/ai/_lib/autoModel": { autoModelEnabled: async () => false },
    "@/lib/flags/definitions/htpr-8049-always-use-this-key": { HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG: "htpr-8049-always-use-this-key" },
    "@/lib/ai/forcedTeamKey": loadModule("src/lib/ai/forcedTeamKey.ts"),
    "@/lib/flags": stubFlags({ "htpr-8049-always-use-this-key": false }),
    "@/lib/crypto/byokCipher": { decryptByokSecret: (value) => { calls.decrypted.push(value); return value; } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/app/api/ai/_lib/modelProvider": {
      isVercelAiGatewayKey: (key) => typeof key === "string" && key.startsWith("vck_"),
      registerManagedGatewayKey: () => {},
    },
    "@/lib/aiModelOptions": catalog,
    "@/lib/aiProviders": providers,
    "@/lib/ai/customEndpoint": customEndpoint,
    "@/app/api/ai/_lib/managedGatewayKeys": { MANAGED_TEAM_GATEWAY_PROVIDER: "managed_gateway" },
    "@/app/api/ai/_lib/planGate": { storePlanIdForProject: async () => "Pro" },
    "@/app/api/ai/chat/stream/modelFallback": {},
    "@/lib/ai/modelFundingGuard": { fallbackRunsOnOurOwnGatewayKey: () => false },
  });
  return { api, calls };
}

function settingsHarness({ paid = true, gdpr = false, allowed = true } = {}) {
  const writes = [], decrypted = [];
  const settings = { gdprSafeMode: gdpr };
  const transaction = { teamByokApiKey: {
    findMany: async () => [{ provider: "baseten", enabled: true, ciphertext: fakeKey }],
    upsert: async (value) => writes.push(value),
    deleteMany: async (value) => writes.push(value),
  } };
  const api = load("src/pages/api/teams/byokKeys.ts", {
    "@/lib/flags": stubFlags({ "htpr-8049-always-use-this-key": true }),
    "@/lib/flags/definitions/htpr-8049-always-use-this-key": { HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG: "htpr-8049-always-use-this-key" },
    "@/lib/ai/forcedTeamKey": loadModule("src/lib/ai/forcedTeamKey.ts"),
    "@/lib/prisma": { default: {
      user: { findUnique: async () => ({ id: 985 }) },
      team: { findUnique: async () => ({ googleAccount: { userId: allowed ? 985 : 1 }, members: [] }) },
    } },
    "@/lib/crypto/byokCipher": {
      decryptByokSecret: (value) => { decrypted.push(value); return value; },
      encryptByokSecret: (value) => `encrypted:${value}`,
    },
    "@/lib/crypto/maskByokSecret": { maskByokSecret: (value) => `masked:${value.slice(-4)}` },
    "@/lib/aiProviders": providers,
    "@/utils/controllers/teams/assertTeamByokAccess": { assertUserCanManageTeamByok: async () => allowed ? { ok: true } : { ok: false, status: 403, message: "Forbidden" } },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 985 }) },
    "@/lib/freeTier": { isPaidTeam: async () => paid },
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": { withLockedTeamAiSettings: async (_teamId, update) => update(transaction, settings) },
    "@/lib/ai/customEndpoint": customEndpoint,
  }).default;
  return { writes, decrypted, request: async (method, body = {}) => {
    let status, result;
    await api({ method, headers: {}, query: { teamId: "fixture-team" }, body: { teamId: "fixture-team", provider: "baseten", ...body } }, {
      status(code) { status = code; return this; },
      json(value) { result = value; },
    });
    assert.ok(!JSON.stringify(result).includes(fakeKey));
    return { status, body: result };
  } };
}

function testKeyHarness() {
  const calls = { keys: 0, network: 0 };
  const api = load("src/app/api/settings/byok-test/route.ts", {
    zod: require("zod"),
    "@/app/api/ai/_lib/aiUsage": { logAiUsage: async () => {} },
    "@/lib/net/fetchWithoutBrotli": { fetchWithoutBrotli: async () => { calls.network++; return { status: 200, text: async () => "" }; } },
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => false },
    "next/server": { NextResponse: { json: (body, init) => ({ body, status: init?.status ?? 200 }) } },
    "node:crypto": { randomUUID: () => "fake-lease-id" },
    "@/app/api/ai/_lib/byokKeys": { resolveTeamByokApiKey: async () => { calls.keys++; return fakeKey; } },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 985 }) },
    "@/lib/aiProviders": providers,
    "@/utils/controllers/teams/assertTeamByokAccess": { assertUserCanManageTeamByok: async () => ({ ok: true }) },
    "@/lib/freeTier": { isPaidTeam: async () => true },
    "./providerTest": loadModule("src/app/api/settings/byok-test/providerTest.ts"),
    "@/lib/ai/customEndpoint": customEndpoint,
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": { updateTeamAiSettingsAtomically: async (_teamId, update) => update({}) },
  });
  return { calls, request: () => api.POST({ json: async () => ({ teamId: "fixture-team", provider: "baseten" }) }) };
}

test("a saved Baseten key never routes a chat and is never read", async () => {
  for (const gatewayKey of ["vck_fake-customer", undefined]) {
    const h = routingHarness({ gatewayKey });
    for (const modelKey of modelKeys) {
      const credential = await h.api.getByokOrTeamGatewayApiKeyForModelOption(catalog.getAiModelOptionById(modelKey), [{ provider: "baseten", enabled: true, ciphertext: "fake-request-key" }], lookup);
      assert.equal(credential, gatewayKey ?? "vck_fake-managed");
    }
    assert.equal(await h.api.getByokApiKeyForProvider("baseten", [], lookup), undefined);
    assert.equal(h.calls.keys.includes("baseten"), false);
    assert.equal(h.calls.decrypted.includes(fakeKey), false);
  }
});

test("settings GET leaves out a saved Baseten key without decrypting it", async () => {
  const h = settingsHarness();
  const result = await h.request("GET");
  assert.equal(result.status, 200);
  assert.equal(result.body.keys.some((row) => row.provider === "baseten"), false);
  assert.equal(h.decrypted.length, 0);
});

test("saving, enabling or always using a Baseten key is refused without a write", async () => {
  for (const body of [{ apiKey: fakeKey }, { enabled: true }, { enabled: false, apiKey: fakeKey }, { alwaysUse: true }]) {
    const h = settingsHarness();
    assert.equal((await h.request("POST", body)).status, 403);
    assert.equal(h.writes.length, 0);
  }
});

test("an authorized team can still remove or disable a saved Baseten key on Free or in GDPR safe mode", async () => {
  for (const body of [{ clearSecret: true }, { enabled: false }]) {
    const h = settingsHarness({ paid: false, gdpr: true });
    assert.equal((await h.request("POST", body)).status, 200);
    assert.equal(h.writes.length, 1);
    const denied = settingsHarness({ allowed: false });
    assert.equal((await denied.request("POST", body)).status, 403);
    assert.equal(denied.writes.length, 0);
  }
});

test("Test key refuses Baseten before reading the key or calling the network", async () => {
  const h = testKeyHarness();
  assert.equal((await h.request()).status, 403);
  assert.deepEqual(h.calls, { keys: 0, network: 0 });
});
