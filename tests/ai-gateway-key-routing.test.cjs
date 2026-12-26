const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { stubModule: stubCached, reloadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const ai = require("ai");
stubCached({ after() {} }, "ai", {
  ...ai,
  wrapLanguageModel: (options) => Object.assign(ai.wrapLanguageModel(options), {
    config: options.model.config,
  }),
});
let jitiEntryId = 0;

const stubbedModulePaths = [
  "src/app/api/ai/_lib/aiFunding.ts",
  "src/app/api/ai/_lib/aiUsage.ts",
  "src/app/api/ai/_lib/byokKeys.ts",
  "src/app/api/ai/_lib/customInstructions.ts",
  "src/app/api/ai/_lib/editorAi.ts",
  "src/app/api/ai/_lib/modelProvider.ts",
  "src/app/api/ai/_lib/modelProviderEditorSelection.ts",
  "src/app/api/ai/_lib/planGate.ts",
  "src/app/api/ai/_lib/planAllowancePolicy.ts",
  "src/app/api/ai/_lib/providerGate.ts",
  "src/lib/ai/chatStream/models.ts",
  "src/lib/crypto/byokCipher.ts",
  "src/lib/flags.ts",
  "src/lib/net/fetchWithoutBrotli.ts",
  "src/lib/prisma.ts",
  "src/utils/controllers/projects/getAllIncludes.ts",
  "src/utils/controllers/turbopuffer/turbopufferHelper.ts",
];

function resetModules() {
  for (const relativePath of stubbedModulePaths) {
    reloadModule(relativePath);
  }
}

function stubModule(relativePath, exports) {
  stubCached({ after() {} }, relativePath, exports);
}

function stubPlan(plan = "Pro") {
  stubModule("src/lib/flags.ts", { isFeatureEnabled: async () => false });
  stubModule("src/app/api/ai/_lib/planAllowancePolicy.ts", { teamPlanAllowanceEnabled: async () => false });
  stubModule("src/app/api/ai/_lib/planGate.ts", {
    assertImageModelAllowedForPlan: async () => {},
    assertModelAllowedForPlan: async () => {},
    haiku55ModelEnabled: async () => false,
    storePlanIdForProject: async () =>
      typeof plan === "function" ? plan() : plan,
  });
}

function loadTs(relativePath) {
  const jiti = require("jiti")(
    path.join(root, `tests/jiti-entry-${++jitiEntryId}.cjs`),
    {
      interopDefault: true,
      alias: { "@": path.join(root, "src") },
    },
  );
  return jiti(path.join(root, relativePath));
}

test("canonical and custom deal Stripe prices map to Pro", () => {
  process.env.NEXT_PUBLIC_STRIPE_MONTHLY_PRICE_ID_02 =
    "price_1QjJeDIhmcH60VcciHzZ3mTJ";
  process.env.NEXT_PUBLIC_STRIPE_YEARLY_PRICE_ID_02 =
    "price_1QjJf8IhmcH60VccNUrF7YJf";

  const { planKindFromStripePriceId } = loadTs(
    "src/lib/planFromStripePriceId.ts",
  );

  assert.deepEqual(
    planKindFromStripePriceId("price_1QjJeDIhmcH60VcciHzZ3mTJ"),
    { storePlanId: "Pro", billingInterval: "month" },
  );
  assert.deepEqual(
    planKindFromStripePriceId("price_1QjJf8IhmcH60VccNUrF7YJf"),
    { storePlanId: "Pro", billingInterval: "year" },
  );
  assert.deepEqual(
    planKindFromStripePriceId("price_1QCKkpIhmcH60Vcc2RqVACTc"),
    { storePlanId: "Pro", billingInterval: "month" },
  );
});

test("platform-managed team gateway key is used without byokProviderFlags", async () => {
  resetModules();
  stubPlan();
  const teamGatewayKey = "vck_team_gateway_key";
  const defaultGatewayKey = "vck_default_gateway_key";
  const projectId = 3853;
  const userId = 1000;
  const teamId = "team_gateway";
  const findUniqueCalls = [];

  process.env.AI_GATEWAY_API_KEY = defaultGatewayKey;

  stubModule("src/lib/prisma.ts", {
    default: {
      project: {
        findFirst: async ({ where, select }) => {
          assert.equal(where.id, projectId);
          assert.equal(select.teamId, true);
          return { teamId };
        },
      },
      teamByokApiKey: {
        findUnique: async (args) => {
          findUniqueCalls.push(args);
          const provider = args.where.teamId_provider.provider;
          return provider === "managed_gateway"
            ? { enabled: true, ciphertext: teamGatewayKey }
            : null;
        },
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  const { selectTaskWriterModel } = loadTs("src/app/api/ai/_lib/editorAi.ts");

  const selected = await selectTaskWriterModel({
    sourceSelected: "openai",
    modelSelected: "gpt-6.2-sol",
    byokProviderFlags: [],
    projectId,
    userId,
    feature: "task-writer",
  });

  assert.deepEqual(
    findUniqueCalls.map((call) => call.where),
    [
      { teamId_provider: { teamId, provider: "openai" } },
      { teamId_provider: { teamId, provider: "gateway" } },
      { teamId_provider: { teamId, provider: "openai" } },
      { teamId_provider: { teamId, provider: "claude" } },
      { teamId_provider: { teamId, provider: "managed_gateway" } },
    ],
  );
  assert.ok(selected.model);
  const { getTeamGatewayFunding } = loadTs("src/app/api/ai/_lib/byokKeys.ts");
  assert.deepEqual(await getTeamGatewayFunding({ trustedTeamId: teamId }), {
    apiKey: teamGatewayKey,
    source: "managed",
  });
  assert.notEqual(teamGatewayKey, defaultGatewayKey);
});

test("customer gateway BYOK overrides the platform-managed team key", async () => {
  resetModules();
  stubPlan("BYOK");
  const teamId = "team_customer_gateway";
  const customerGatewayKey = "vck_customer_gateway";
  const managedGatewayKey = "vck_managed_gateway";

  stubModule("src/lib/prisma.ts", {
    default: {
      teamByokApiKey: {
        findUnique: async ({ where }) => {
          const provider = where.teamId_provider.provider;
          if (provider === "gateway") {
            return { enabled: true, ciphertext: customerGatewayKey };
          }
          if (provider === "managed_gateway") {
            return { enabled: true, ciphertext: managedGatewayKey };
          }
          return null;
        },
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  const { getTeamGatewayApiKey, getTeamGatewayFunding } = loadTs(
    "src/app/api/ai/_lib/byokKeys.ts",
  );
  assert.equal(
    await getTeamGatewayApiKey({ trustedTeamId: teamId }),
    customerGatewayKey,
  );
  assert.deepEqual(await getTeamGatewayFunding({ trustedTeamId: teamId }), {
    apiKey: customerGatewayKey,
    source: "customer",
  });
});

test("customer vck credentials in provider flags override funded team keys", async () => {
  resetModules();
  stubPlan("BYOK");
  const customerGatewayKey = "vck_customer_provider_flag";

  stubModule("src/lib/prisma.ts", {
    default: {
      teamByokApiKey: {
        findUnique: async () => {
          throw new Error("funded team lookup must not run");
        },
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  const { getByokOrTeamGatewayApiKey } = loadTs(
    "src/app/api/ai/_lib/byokKeys.ts",
  );
  assert.equal(
    await getByokOrTeamGatewayApiKey(
      "openai",
      [{ provider: "openai", enabled: true, ciphertext: customerGatewayKey }],
      { trustedTeamId: "funded_team" },
    ),
    customerGatewayKey,
  );
});

test("GDPR safe mode blocks China-hosted runtime credentials and gateway fallback", async () => {
  resetModules();
  stubPlan("BYOK");
  const teamId = "gdpr_safe_team";
  const settings = {
    gdprSafeMode: true,
    providers: { deepseek: true },
  };
  process.env.AI_GATEWAY_API_KEY = "vck_shared_allowance";

  stubModule("src/lib/prisma.ts", {
    default: {
      team: {
        findUnique: async ({ where, select }) => {
          assert.deepEqual(where, { id: teamId });
          assert.equal(select.aiProviderSettings, true);
          return { aiProviderSettings: settings };
        },
      },
      teamByokApiKey: {
        findUnique: async ({ where }) => ({
          enabled: true,
          ciphertext: "saved-deepseek-key",
          team: { aiProviderSettings: settings },
          provider: where.teamId_provider.provider,
        }),
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  const {
    getByokApiKeyForProvider,
    getByokOrTeamGatewayApiKey,
    resolveTeamByokApiKey,
  } = loadTs("src/app/api/ai/_lib/byokKeys.ts");
  const lookup = { trustedTeamId: teamId };

  assert.equal(
    await getByokApiKeyForProvider(
      "deepseek",
      [
        {
          provider: "deepseek",
          enabled: true,
          ciphertext: "flag-deepseek-key",
        },
      ],
      lookup,
    ),
    undefined,
  );
  assert.equal(await resolveTeamByokApiKey("deepseek", lookup), undefined);
  assert.equal(
    await getByokOrTeamGatewayApiKey("deepseek", [], lookup),
    undefined,
  );
});

test("GDPR safe mode allows only declared-compliant custom endpoints", async () => {
  resetModules();
  stubPlan("BYOK");
  const teamId = "gdpr_custom_team";
  const settings = { gdprSafeMode: true };
  const { serializeCustomEndpointConfig } = loadTs(
    "src/lib/ai/customEndpoint.ts",
  );
  const compliant = serializeCustomEndpointConfig({
    apiKey: "compliant-custom-key",
    baseUrl: "https://eu.example.com/v1",
    gdprCompliant: true,
    modelId: "eu-model",
  });
  const undeclared = serializeCustomEndpointConfig({
    apiKey: "undeclared-custom-key",
    baseUrl: "https://unknown.example.com/v1",
    gdprCompliant: false,
    modelId: "unknown-model",
  });
  let savedCiphertext = compliant;

  stubModule("src/lib/prisma.ts", {
    default: {
      team: {
        findUnique: async () => ({ aiProviderSettings: settings }),
      },
      teamByokApiKey: {
        findUnique: async () => ({
          enabled: true,
          ciphertext: savedCiphertext,
          team: { aiProviderSettings: settings },
        }),
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  const {
    getByokApiKeyForProvider,
    getByokOrTeamGatewayApiKey,
    resolveTeamCustomEndpoint,
  } = loadTs("src/app/api/ai/_lib/byokKeys.ts");
  const lookup = { trustedTeamId: teamId };

  assert.equal(
    (await resolveTeamCustomEndpoint(lookup)).apiKey,
    "compliant-custom-key",
  );
  assert.equal(
    await getByokApiKeyForProvider(
      "custom",
      [{ provider: "custom", enabled: true, ciphertext: compliant }],
      lookup,
    ),
    "compliant-custom-key",
  );

  savedCiphertext = undeclared;
  assert.equal(await resolveTeamCustomEndpoint(lookup), undefined);
  assert.equal(
    await getByokOrTeamGatewayApiKey(
      "custom",
      [{ provider: "custom", enabled: true, ciphertext: undeclared }],
      lookup,
    ),
    undefined,
  );
});

test("platform-managed gateway keys are not customer BYOK providers", () => {
  resetModules();
  const { BYOK_PROVIDER_KEYS } = loadTs("src/lib/aiProviders.ts");
  const { MANAGED_TEAM_GATEWAY_PROVIDER } = loadTs(
    "src/app/api/ai/_lib/managedGatewayKeys.ts",
  );

  assert.equal(MANAGED_TEAM_GATEWAY_PROVIDER, "managed_gateway");
  assert.equal(
    BYOK_PROVIDER_KEYS.includes(MANAGED_TEAM_GATEWAY_PROVIDER),
    false,
  );
});

test("allowance-wrapped Gateway models retain team-tag routing", () => {
  resetModules();
  const sharedGatewayKey = "vck_shared_tagged_gateway";
  process.env.AI_GATEWAY_API_KEY = sharedGatewayKey;

  const { providerOptionsForAiModel, resolveGatewayModel } = loadTs(
    "src/app/api/ai/_lib/modelProvider.ts",
  );
  const model = resolveGatewayModel("openai/gpt-6-luna", sharedGatewayKey);

  assert.equal(model.provider, "gateway");
  assert.deepEqual(
    providerOptionsForAiModel(model, "chat", {
      teamId: "team-tagged",
      projectId: 15,
      userId: 6,
    }),
    {
      gateway: {
        tags: ["chat", "team:team-tagged", "board:15", "user:6"],
      },
    },
  );
});

test("automatic system features keep team attribution without member spend", () => {
  resetModules();
  const sharedGatewayKey = "vck_shared_system_gateway";
  process.env.AI_GATEWAY_API_KEY = sharedGatewayKey;

  const { providerOptionsForAiModel, resolveGatewayModel } = loadTs(
    "src/app/api/ai/_lib/modelProvider.ts",
  );
  const model = resolveGatewayModel("openai/gpt-6-luna", sharedGatewayKey);

  assert.deepEqual(
    providerOptionsForAiModel(model, "summary", {
      teamId: "team-system",
      projectId: 15,
      userId: 6,
    }),
    {
      gateway: {
        tags: [
          "summary",
          "included-with-hypertask",
          "team:team-system",
          "board:15",
        ],
      },
    },
  );
});

test("premium team inference fails closed when the team has no dedicated key", async () => {
  resetModules();
  const defaultGatewayKey = "vck_default_gateway_key";
  const projectId = 3854;
  const userId = 1000;
  const teamId = "team_without_key";

  process.env.AI_GATEWAY_API_KEY = defaultGatewayKey;
  delete process.env.AI_GATEWAY_ENABLED;

  stubModule("src/lib/prisma.ts", {
    default: {
      project: {
        findFirst: async () => ({ teamId }),
      },
      team: {
        findUnique: async () => ({
          id: teamId,
          activeSubscriptionPlanId: "sub_pro",
          compedUntil: null,
          subscriptionPlan: [
            {
              subscriptionId: "sub_pro",
              subscriptionStatus: "active",
              priceId: "price_1QjJeDIhmcH60VcciHzZ3mTJ",
            },
          ],
        }),
      },
      teamByokApiKey: {
        findUnique: async () => null,
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  const { selectTaskWriterModel } = loadTs("src/app/api/ai/_lib/editorAi.ts");

  await assert.rejects(
    selectTaskWriterModel({
      sourceSelected: "openai",
      modelSelected: "gpt-6.2-sol",
      byokProviderFlags: [],
      projectId,
      userId,
      feature: "task-writer",
    }),
    /dedicated team AI Gateway key/,
  );
});

test("Free and BYOK teams use the shared included-allowance gateway key", async () => {
  resetModules();
  stubModule("src/app/api/ai/_lib/planAllowancePolicy.ts", { teamPlanAllowanceEnabled: async () => false });
  const sharedGatewayKey = "vck_shared_free_allowance";
  const teamId = "team_free_allowance";
  let plan = "Free";
  process.env.AI_GATEWAY_API_KEY = sharedGatewayKey;

  stubModule("src/lib/prisma.ts", {
    default: {
      project: { findFirst: async () => ({ teamId }) },
      teamByokApiKey: { findUnique: async () => null },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });
  stubModule("src/app/api/ai/_lib/planGate.ts", {
    storePlanIdForProject: async () => plan,
  });

  const { getTeamGatewayApiKey, getTeamGatewayFunding } = loadTs(
    "src/app/api/ai/_lib/byokKeys.ts",
  );

  assert.equal(
    await getTeamGatewayApiKey({ trustedTeamId: teamId }),
    sharedGatewayKey,
  );
  assert.deepEqual(await getTeamGatewayFunding({ trustedTeamId: teamId }), {
    apiKey: sharedGatewayKey,
    source: "shared",
  });
  plan = "BYOK";
  assert.equal(
    await getTeamGatewayApiKey({ trustedTeamId: teamId }),
    sharedGatewayKey,
  );
});

test("caller-supplied team IDs cannot select the shared allowance without access", async () => {
  resetModules();
  process.env.AI_GATEWAY_API_KEY = "vck_shared_free_allowance";

  stubModule("src/lib/prisma.ts", {
    default: {
      team: { findFirst: async () => null },
      teamByokApiKey: {
        findUnique: async () => {
          throw new Error("key lookup must not run for an inaccessible team");
        },
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });
  stubModule("src/app/api/ai/_lib/planGate.ts", {
    storePlanIdForProject: async () => {
      throw new Error("plan lookup must not run for an inaccessible team");
    },
  });

  const { getTeamGatewayApiKey } = loadTs("src/app/api/ai/_lib/byokKeys.ts");
  assert.equal(
    await getTeamGatewayApiKey({ teamId: "other_team", userId: 1000 }),
    undefined,
  );
});

test("current plan prevents stale funded rows from surviving a downgrade", async () => {
  resetModules();
  const sharedGatewayKey = "vck_shared_free_allowance";
  const customerGatewayKey = "vck_customer_gateway";
  const managedGatewayKey = "vck_managed_gateway";
  let plan = "Free";
  let includeCustomerGateway = true;
  process.env.AI_GATEWAY_API_KEY = sharedGatewayKey;
  stubPlan(() => plan);

  stubModule("src/lib/prisma.ts", {
    default: {
      teamByokApiKey: {
        findUnique: async ({ where }) => {
          const provider = where.teamId_provider.provider;
          if (provider === "gateway" && includeCustomerGateway) {
            return { enabled: true, ciphertext: customerGatewayKey };
          }
          if (provider === "managed_gateway") {
            return { enabled: true, ciphertext: managedGatewayKey };
          }
          return null;
        },
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  const { getTeamGatewayApiKey } = loadTs("src/app/api/ai/_lib/byokKeys.ts");
  const lookup = { trustedTeamId: "downgraded_team" };

  assert.equal(await getTeamGatewayApiKey(lookup), sharedGatewayKey);
  plan = "BYOK";
  includeCustomerGateway = false;
  assert.equal(await getTeamGatewayApiKey(lookup), sharedGatewayKey);
  plan = "Pro";
  assert.equal(await getTeamGatewayApiKey(lookup), managedGatewayKey);
});

test("BYOK system routes honor customer vck keys in legacy provider slots", async () => {
  resetModules();
  const customerGatewayKey = "vck_customer_openai_slot";
  stubPlan("BYOK");

  stubModule("src/lib/prisma.ts", {
    default: {
      teamByokApiKey: {
        findUnique: async ({ where }) =>
          where.teamId_provider.provider === "openai"
            ? { enabled: true, ciphertext: customerGatewayKey }
            : null,
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  const { getTeamGatewayApiKey } = loadTs("src/app/api/ai/_lib/byokKeys.ts");
  assert.equal(
    await getTeamGatewayApiKey({ trustedTeamId: "byok_team" }),
    customerGatewayKey,
  );
});

test("the managed gateway registry covers 14 teams without using the shared key", () => {
  const registry = JSON.parse(
    fs.readFileSync(
      path.join(root, "config/managed-team-gateway-keys.json"),
      "utf8",
    ),
  );
  const credentialNames = new Set(
    registry.map((target) => target.credentialEnv),
  );

  assert.equal(registry.length, 14);
  assert.equal(credentialNames.size, 11);
  assert.equal(credentialNames.has("GATEWAY_KEY_TRIALS"), false);
  assert.ok(
    registry.every(
      (target) => target.teamId || (target.teamIdPrefix && target.ownerEmail),
    ),
  );
});

test("task writer option ids map to provider options and legacy model strings fall back", async () => {
  resetModules();
  const projectId = 3855;
  const teamContext = { teamId: "team_model_options", settings: {} };
  process.env.AI_GATEWAY_API_KEY = "vck_default_gateway_key";
  delete process.env.AI_GATEWAY_ENABLED;

  stubModule("src/lib/prisma.ts", {
    default: {
      project: {
        findFirst: async () => null,
        findUnique: async () => ({
          team: {
            activeSubscriptionPlanId: "sub_pro",
            subscriptionPlan: [
              {
                subscriptionId: "sub_pro",
                subscriptionStatus: "active",
                priceId: "price_1QCKkpIhmcH60Vcc2RqVACTc",
              },
            ],
          },
        }),
      },
      team: {
        findUnique: async ({ where }) =>
          where.id === "team_pro" || where.id === "team_model_options"
            ? {
                activeSubscriptionPlanId: "sub_pro",
                subscriptionPlan: [
                  {
                    subscriptionId: "sub_pro",
                    subscriptionStatus: "active",
                    priceId: "price_1QCKkpIhmcH60Vcc2RqVACTc",
                  },
                ],
              }
            : { activeSubscriptionPlanId: null, subscriptionPlan: [] },
      },
      teamByokApiKey: {
        findUnique: async ({ where }) =>
          where.teamId_provider.provider === "gateway"
            ? { enabled: true, ciphertext: "vck_team_model_options" }
            : null,
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  let grokGemini4FlagOn = false;
  stubModule("src/lib/flags.ts", {
    isFeatureEnabled: async (key) => grokGemini4FlagOn && key === "htpr-7939-grok-gemini4-models",
  });
  const { selectTaskWriterModel } = loadTs("src/app/api/ai/_lib/editorAi.ts");
  const { defaultAiModelOption, preferredAiModelOption } = loadTs(
    "src/lib/aiModelOptions.ts",
  );

  assert.equal(defaultAiModelOption.id, "gemini-3.5-flash-lite");
  assert.equal(preferredAiModelOption.id, "gpt-6-luna");
  assert.equal(preferredAiModelOption.effort, "standard");
  assert.deepEqual(preferredAiModelOption.providerOptions?.openai, {
    reasoningEffort: "medium",
  });

  const gptThinking = await selectTaskWriterModel({
    sourceSelected: "openai",
    modelSelected: "gpt-6.2-sol-high",
    byokProviderFlags: [],
    teamContext,
  });
  assert.equal(gptThinking.provider, "openai");
  assert.equal(gptThinking.modelId, "gpt-6.2-sol");
  assert.deepEqual(gptThinking.providerOptions?.openai, {
    reasoningEffort: "high",
  });

  const luna = await selectTaskWriterModel({
    sourceSelected: "openai",
    modelSelected: "gpt-6-luna",
    byokProviderFlags: [],
    teamContext,
  });
  assert.equal(luna.provider, "openai");
  assert.equal(luna.modelId, "gpt-6-luna");
  assert.deepEqual(luna.providerOptions?.openai, {
    reasoningEffort: "medium",
  });

  const paidDefault = await selectTaskWriterModel({
    aiFeature: "taskWriter",
    byokProviderFlags: [],
    teamContext,
  });
  assert.equal(paidDefault.provider, "claude");
  assert.equal(paidDefault.modelId, "claude-haiku-5.5");

  for (const modelId of ["gpt-5.6-terra", "gpt-6.1-terra"]) {
    const terra = await selectTaskWriterModel({
      sourceSelected: "openai",
      modelSelected: modelId,
      byokProviderFlags: [],
      projectId,
      teamContext,
    });
    assert.equal(terra.provider, "openai");
    assert.equal(terra.modelId, "gpt-6.1-terra");
    assert.deepEqual(terra.providerOptions?.openai, {
      reasoningEffort: "medium",
    });
  }

  await assert.rejects(
    selectTaskWriterModel({
      sourceSelected: "openai",
      modelSelected: "gpt-6.2-sol",
      byokProviderFlags: [],
      teamContext: { teamId: "team_free", settings: {} },
    }),
    /paid plan or your own API key/,
  );

  const paidTeamGemini = await selectTaskWriterModel({
    sourceSelected: "gateway",
    modelSelected: "gemini-3.8-flash",
    modelOptionId: "gemini-3.8-flash",
    byokProviderFlags: [],
    teamContext: { teamId: "team_pro", settings: {} },
  });
  assert.equal(paidTeamGemini.modelId, "google/gemini-3.8-flash");

  for (const modelKey of ["gemini-4-argon", "grok-4.7"]) {
    const flagOff = await selectTaskWriterModel({
      sourceSelected: "gateway",
      modelSelected: modelKey,
      modelOptionId: modelKey,
      byokProviderFlags: [],
      teamContext: { teamId: "team_pro", settings: {} },
    });
    assert.notEqual(flagOff.modelId, modelKey === "grok-4.7" ? "spacexai/grok-4.7" : "google/gemini-4-argon");
  }
  grokGemini4FlagOn = true;
  for (const [modelKey, modelId] of [
    ["gemini-4-argon", "google/gemini-4-argon"],
    ["grok-4.7", "spacexai/grok-4.7"],
  ]) {
    const paidTeam = await selectTaskWriterModel({
      sourceSelected: "gateway",
      modelSelected: modelKey,
      modelOptionId: modelKey,
      byokProviderFlags: [],
      teamContext: { teamId: "team_pro", settings: {} },
    });
    assert.equal(paidTeam.modelId, modelId);
  }
  grokGemini4FlagOn = false;

  await assert.rejects(
    selectTaskWriterModel({
      sourceSelected: "gateway",
      modelSelected: "gemini-3.8-flash",
      modelOptionId: "gemini-3.8-flash",
      byokProviderFlags: [],
    }),
    /paid plan or your own API key/,
  );

  const claudeInstant = await selectTaskWriterModel({
    sourceSelected: "claude",
    modelSelected: "claude-sonnet-5-5-instant",
    byokProviderFlags: [],
    teamContext,
  });
  assert.equal(claudeInstant.provider, "claude");
  assert.equal(claudeInstant.modelId, "claude-sonnet-5.6");
  assert.deepEqual(claudeInstant.providerOptions?.anthropic, {
    thinking: { type: "disabled" },
    effort: "low",
  });
  assert.equal("temperature" in claudeInstant.settings, false);

  const legacySelection = await selectTaskWriterModel({
    sourceSelected: "claude",
    modelSelected: "claude-sonnet-5",
    byokProviderFlags: [],
    teamContext,
  });
  assert.equal(legacySelection.provider, "claude");
  assert.equal(legacySelection.modelId, "claude-sonnet-5.6");
});

async function selectFreeTeamDefault() {
  resetModules();
  const teamId = "team_free_default";
  process.env.AI_GATEWAY_API_KEY = "vck_shared_allowance";

  stubModule("src/lib/prisma.ts", {
    default: {
      team: {
        findUnique: async ({ where }) => {
          assert.equal(where.id, teamId);
          return { activeSubscriptionPlanId: null, subscriptionPlan: [] };
        },
      },
      teamByokApiKey: {
        findUnique: async () => null,
      },
      userSetting: { findUnique: async () => null },
    },
  });
  stubModule("src/lib/flags.ts", {
    isFeatureEnabled: async () => false,
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  const { selectTaskWriterModel } = loadTs("src/app/api/ai/_lib/editorAi.ts");
  return selectTaskWriterModel({
    aiFeature: "writeWithAi",
    teamContext: { teamId, settings: {}, userId: 1000 },
    userId: 1000,
  });
}

test("a Free editor request defaults to Haiku", async () => {
  const selected = await selectFreeTeamDefault();
  assert.equal(selected.provider, "claude");
  assert.equal(selected.modelId, "claude-haiku-5.5");
});

test("a saved GPT 5.4 Mini on a Free team resolves to Luna", async () => {
  resetModules();
  process.env.AI_GATEWAY_API_KEY = "vck_shared_allowance";
  stubModule("src/lib/prisma.ts", {
    default: {
      team: {
        findUnique: async () => ({ activeSubscriptionPlanId: null, subscriptionPlan: [] }),
      },
      teamByokApiKey: { findUnique: async () => null },
    },
  });
  stubModule("src/lib/flags.ts", { isFeatureEnabled: async () => false });
  stubModule("src/lib/crypto/byokCipher.ts", { decryptByokSecret: (c) => c });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });
  const { selectTaskWriterModel } = loadTs("src/app/api/ai/_lib/editorAi.ts");
  const selected = await selectTaskWriterModel({
    sourceSelected: "openai",
    modelSelected: "gpt-5.4-mini",
    modelOptionId: "gpt-5.4-mini",
    teamContext: { teamId: "team_free_default", settings: {}, userId: 1000 },
    userId: 1000,
  });
  assert.equal(selected.modelId, "gpt-6-luna");
});

test("retired model options keep their saved variant and price tier", () => {
  const { getAiModelOptionById, getAiModelDefinition } = loadTs("src/lib/aiModelOptions.ts");
  for (const [oldBase, newBase, suffixes] of [
    ["gpt-5.6-luna", "gpt-6-luna", ["", "-light", "-high"]],
    ["gpt-5.6-terra", "gpt-6.1-terra", ["", "-light", "-high"]],
    ["gpt-5.6-sol", "gpt-6.2-sol", ["", "-light", "-high"]],
    ["gpt-6-sol", "gpt-6.2-sol", ["", "-light", "-high"]],
    ["gpt-6.1-sol", "gpt-6.2-sol", ["", "-light", "-high"]],
    ["claude-opus-5", "claude-opus-5-6", ["-instant", "-thinking"]],
    ["claude-sonnet-5", "claude-sonnet-5-6", ["-instant", "-thinking"]],
  ]) {
    for (const suffix of suffixes) {
      const option = getAiModelOptionById(oldBase + suffix);
      assert.equal(option?.id, newBase + suffix);
      assert.equal(option?.model, newBase.replace(/^(claude-(?:opus|sonnet)-5)-6$/, "$1.6"));
    }
  }
  assert.equal(getAiModelOptionById("gpt-6-luna")?.id, "gpt-6-luna");
  assert.equal(getAiModelOptionById("gpt-5.5-instant")?.id, "gpt-6.2-sol-light");
  assert.equal(getAiModelOptionById("gpt-5.5-thinking")?.id, "gpt-6.2-sol-high");
  assert.equal(getAiModelOptionById("kimi-k2.6")?.id, "kimi-k3.1-pro");
  assert.equal(getAiModelDefinition("gpt-6-luna").priceTier, 2);
  assert.equal(getAiModelDefinition("gpt-6.1-terra").priceTier, 2);
  assert.equal(getAiModelDefinition("gpt-6.2-sol").priceTier, 3);
  assert.equal(getAiModelDefinition("claude-opus-5-6").priceTier, 3);
});

test("Opus 5.6 uses the gateway dot slug and the direct Anthropic dash slug", () => {
  const { getAiModelOptionById } = loadTs("src/lib/aiModelOptions.ts");
  const { resolveAiModel } = loadTs("src/app/api/ai/_lib/modelProvider.ts");
  for (const id of ["claude-opus-5-6-instant", "claude-opus-5-6-thinking"]) {
    const option = getAiModelOptionById(id);
    assert.equal(option.model, "claude-opus-5.6");
    assert.equal(option.directModel, "claude-opus-5-6");
    assert.equal(resolveAiModel("claude", option.model, "vck_gateway").modelId, "anthropic/claude-opus-5.6");
    assert.equal(resolveAiModel("claude", option.directModel, "sk-ant-direct").modelId, "claude-opus-5-6");
  }
});

test("model and effort dimensions resolve every supported provider configuration", () => {
  const {
    aiModelOptions,
    getAiEffortLabel,
    getAiModelOption,
    getAiModelOptionById,
  } = loadTs("src/lib/aiModelOptions.ts");

  assert.equal(getAiEffortLabel("gpt-6-luna", "light"), "Light");
  assert.equal(getAiEffortLabel("gpt-6-luna", "standard"), "Standard");
  assert.equal(getAiEffortLabel("gpt-6-luna", "high"), "High");
  assert.equal(getAiEffortLabel("claude-sonnet-5-5", "light"), "Instant");
  assert.equal(getAiEffortLabel("claude-opus-5-5", "high"), "Thinking");

  const openAiReasoning = (reasoningEffort) => ({
    openai: { reasoningEffort },
  });
  const claudeThinking = (type, effort) => ({
    anthropic: { thinking: { type }, effort },
  });
  const expected = [
    ["gpt-6-luna", "light", openAiReasoning("low")],
    ["gpt-6-luna", "standard", openAiReasoning("medium")],
    ["gpt-6-luna", "high", openAiReasoning("high")],
    ["gpt-6.1-terra", "light", openAiReasoning("low")],
    ["gpt-6.1-terra", "standard", openAiReasoning("medium")],
    ["gpt-6.1-terra", "high", openAiReasoning("high")],
    ["gpt-6.2-sol", "light", openAiReasoning("low")],
    ["gpt-6.2-sol", "standard", openAiReasoning("medium")],
    ["gpt-6.2-sol", "high", openAiReasoning("high")],
    ["gpt-6.3-astra", "light", openAiReasoning("low")],
    ["gpt-6.3-astra", "standard", openAiReasoning("medium")],
    ["gpt-6.3-astra", "high", openAiReasoning("high")],
    ["claude-sonnet-5-6", "light", claudeThinking("disabled", "low")],
    ["claude-sonnet-5-6", "high", claudeThinking("adaptive", "high")],
    ["claude-opus-5-6", "light", claudeThinking("disabled", "low")],
    ["claude-opus-5-6", "high", claudeThinking("adaptive", "high")],
    ["deepseek-v4.1-flash", undefined, undefined],
    ["deepseek-v4.1-flash-fast", undefined, undefined],
    ["deepseek-v4-pro", undefined, undefined],
    ["kimi-k2.5", undefined, undefined],
    ["kimi-k3.1-pro", undefined, undefined],
    ["qwen4-max", undefined, undefined],
    ["qwen3.8-max-prime", undefined, undefined],
    ["glm-5.4", undefined, undefined],
    ["glm-5.3-flash", undefined, undefined],
    ["gemini-3.5-flash-lite", undefined, undefined],
    ["gemini-3.8-flash", undefined, undefined],
    ["gemini-4-argon", undefined, undefined],
    ["gemini-4-neon", undefined, undefined],
    ["gemini-3.1-pro-preview", undefined, undefined],
    ["grok-4.7", undefined, undefined],
    ["claude-haiku-5-5", undefined, claudeThinking("adaptive", "medium")],
    ["custom", undefined, undefined],
  ];

  for (const [modelKey, effort, providerOptions] of expected) {
    const option = getAiModelOption(modelKey, effort);
    assert.ok(option, `${modelKey}/${effort ?? "none"} should resolve`);
    assert.deepEqual(option.providerOptions, providerOptions);
  }

  const legacyDimensions = {
    "gpt-5.5-instant": ["gpt-6.2-sol", "light"],
    "gpt-5.5-thinking": ["gpt-6.2-sol", "high"],
    "gpt-5.6-luna": ["gpt-6-luna", "standard"],
    "gpt-5.6-terra": ["gpt-6.1-terra", "standard"],
    "gpt-6.1-terra": ["gpt-6.1-terra", "standard"],
    "gpt-6-sol": ["gpt-6.2-sol", "standard"],
    "gpt-6.1-sol": ["gpt-6.2-sol", "standard"],
    "gpt-6.2-sol": ["gpt-6.2-sol", "standard"],
    "gpt-6-luna": ["gpt-6-luna", "standard"],
    "claude-sonnet-5-instant": ["claude-sonnet-5-6", "light"],
    "claude-sonnet-5-thinking": ["claude-sonnet-5-6", "high"],
    "claude-sonnet-5-5-instant": ["claude-sonnet-5-6", "light"],
    "claude-sonnet-5-5-thinking": ["claude-sonnet-5-6", "high"],
    "claude-opus-5-5-instant": ["claude-opus-5-6", "light"],
    "claude-opus-5-5-thinking": ["claude-opus-5-6", "high"],
    "deepseek-v4.1-flash": ["deepseek-v4.1-flash", undefined],
    "deepseek-v4-flash": ["deepseek-v4.1-flash", undefined],
    "deepseek-v4-pro": ["deepseek-v4-pro", undefined],
    "kimi-k2.5": ["kimi-k2.5", undefined],
    "kimi-k2.6": ["kimi-k3.1-pro", undefined],
    "kimi-k3": ["kimi-k3.1-pro", undefined],
    "kimi-k3.1-pro": ["kimi-k3.1-pro", undefined],
    "qwen3.7-plus": ["qwen4-max", undefined],
    "qwen3.8-max": ["qwen4-max", undefined],
    "qwen3.8-max-prime": ["qwen3.8-max-prime", undefined],
    "glm-5.2": ["glm-5.3-flash", undefined],
    "glm-5.3": ["glm-5.4", undefined],
    "glm-5.3-flash": ["glm-5.3-flash", undefined],
    "gemini-3.1-flash-lite": ["gemini-3.5-flash-lite", undefined],
    "gemini-3.5-flash": ["gemini-3.8-flash", undefined],
    "gemini-3.6-flash": ["gemini-3.8-flash", undefined],
    "gemini-4-argon": ["gemini-4-argon", undefined],
    "gemini-3.1-pro-preview": ["gemini-3.1-pro-preview", undefined],
    "grok-4.7": ["grok-4.7", undefined],
    "grok-4.1-fast-instant": ["gpt-6-luna", "standard"],
    "grok-4.1-fast-thinking": ["gpt-6-luna", "standard"],
    "grok-4.20-instant": ["gpt-6-luna", "standard"],
    "grok-4.20-thinking": ["gpt-6-luna", "standard"],
    "grok-4.5": ["gpt-6-luna", "standard"],
    "claude-haiku-4.5": ["claude-haiku-5-5", undefined],
    "claude-haiku-5-5": ["claude-haiku-5-5", undefined],
    custom: ["custom", undefined],
  };

  for (const [id, dimensions] of Object.entries(legacyDimensions)) {
    const option = getAiModelOptionById(id);
    assert.ok(option, `${id} should remain loadable`);
    assert.deepEqual([option.modelKey, option.effort], dimensions);
  }

  assert.equal(getAiModelOption("claude-haiku-4.5"), undefined);
  assert.equal(aiModelOptions.length, expected.length);
});

test("openai and claude require gateway or direct byok keys", () => {
  resetModules();
  delete process.env.AI_GATEWAY_API_KEY;
  delete process.env.AI_GATEWAY_ENABLED;

  const { resolveAiModel } = loadTs("src/app/api/ai/_lib/modelProvider.ts");

  assert.throws(
    () => resolveAiModel("openai", "gpt-6-luna"),
    /dedicated team AI Gateway key or direct BYOK key/,
  );
  assert.throws(
    () => resolveAiModel("claude", "claude-sonnet-5"),
    /dedicated team AI Gateway key or direct BYOK key/,
  );
  assert.doesNotThrow(() =>
    resolveAiModel("openai", "gpt-6-luna", "sk-customer-key"),
  );
  assert.doesNotThrow(() =>
    resolveAiModel("claude", "claude-sonnet-5", "sk-ant-customer-key"),
  );

  const googleDirect = resolveAiModel(
    "gateway",
    "google/gemini-3.1-flash-lite-preview",
    "google-customer-key",
    undefined,
    "google",
  );
  assert.equal(googleDirect.config.provider, "openai.chat");
  assert.equal(
    googleDirect.config.url({ path: "/chat/completions" }),
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  );

  const customDirect = resolveAiModel("custom", "custom", {
    apiKey: "custom-customer-key",
    baseUrl: "https://gateway.example.com/v1",
    modelId: "llama-4-70b",
  });
  assert.equal(customDirect.config.provider, "openai.chat");
  assert.equal(
    customDirect.config.url({ path: "/chat/completions" }),
    "https://gateway.example.com/v1/chat/completions",
  );
});

test("gateway text and image models require the explicit team key", async () => {
  resetModules();
  const teamGatewayKey = "vck_team_image_key";
  const platformGatewayKey = "vck_platform_gateway_key";
  process.env.AI_GATEWAY_API_KEY = platformGatewayKey;

  const { resolveGatewayImageModel, resolveGatewayModel } = loadTs(
    "src/app/api/ai/_lib/modelProvider.ts",
  );

  assert.throws(
    () => resolveGatewayModel("google/gemini-3-pro-image"),
    /dedicated team AI Gateway key/,
  );
  assert.throws(
    () => resolveGatewayImageModel("openai/gpt-image-1"),
    /dedicated team AI Gateway key/,
  );

  const languageImageModel = resolveGatewayModel(
    "google/gemini-3-pro-image",
    teamGatewayKey,
  );
  const nativeImageModel = resolveGatewayImageModel(
    "openai/gpt-image-1",
    teamGatewayKey,
  );
  for (const model of [languageImageModel, nativeImageModel]) {
    const headers = await model.config.headers();
    assert.equal(headers.authorization, `Bearer ${teamGatewayKey}`);
    assert.notEqual(headers.authorization, `Bearer ${platformGatewayKey}`);
  }
});

test("provider defaults and explicit team settings resolve consistently", () => {
  const {
    enabledProvidersForTeam,
    isByokProviderRestrictedInGdprSafeMode,
    isGdprSafeModeEnabled,
    resolveTeamProviderEnabled,
  } = loadTs("src/lib/aiProviders.ts");

  assert.deepEqual(enabledProvidersForTeam(undefined), [
    "openai",
    "anthropic",
    "google",
    "xai",
  ]);
  assert.equal(resolveTeamProviderEnabled(undefined, "deepseek"), false);
  assert.equal(
    resolveTeamProviderEnabled(
      { providers: { openai: false, deepseek: true } },
      "openai",
    ),
    false,
  );
  assert.deepEqual(
    enabledProvidersForTeam({
      providers: {
        openai: false,
        anthropic: false,
        google: false,
        xai: false,
        deepseek: true,
      },
    }),
    ["deepseek"],
  );
  assert.equal(isGdprSafeModeEnabled({ gdprSafeMode: true }), true);
  assert.equal(isByokProviderRestrictedInGdprSafeMode("deepseek"), true);
  assert.equal(isByokProviderRestrictedInGdprSafeMode("custom"), false);
  assert.equal(
    resolveTeamProviderEnabled(
      { gdprSafeMode: true, providers: { deepseek: true } },
      "deepseek",
    ),
    false,
  );
  assert.deepEqual(
    enabledProvidersForTeam({
      gdprSafeMode: true,
      providers: { openai: true, deepseek: true, moonshot: true },
    }),
    ["openai", "anthropic", "google", "xai"],
  );

  const { shouldBlockAiDueToByokProvider } = loadTs(
    "src/lib/byokSelectedProviderGate.ts",
  );
  assert.equal(
    shouldBlockAiDueToByokProvider(
      { storePlanId: "BYOK", byokProviderFlags: [] },
      "gateway",
    ),
    false,
  );
  assert.equal(
    shouldBlockAiDueToByokProvider(
      {
        storePlanId: "BYOK",
        byokProviderFlags: [{ provider: "gateway", enabled: true }],
      },
      "openai",
    ),
    false,
  );
});

test("AI model mention labels resolve to a base model option", () => {
  const { resolveAiImageModelMention, resolveAiModelMention } = loadTs(
    "src/lib/aiModelOptions.ts",
  );

  const resolved = resolveAiModelMention("Opus 5.6");
  assert.equal(resolved.definition.key, "claude-opus-5-6");
  assert.equal(resolved.modelOption.id, "claude-opus-5-6-instant");

  assert.equal(
    resolveAiImageModelMention("Nano Banana").gatewayModel,
    "google/gemini-nano-banana-3",
  );
  assert.equal(
    resolveAiImageModelMention("GPT Image").gatewayModel,
    "openai/gpt-image-1",
  );
});

test("disabled provider selections fall back and gateway-only models keep full slugs", async () => {
  resetModules();
  stubPlan();
  process.env.AI_GATEWAY_API_KEY = "vck_default_gateway_key";
  delete process.env.AI_GATEWAY_ENABLED;

  let settings = { providers: { openai: false, anthropic: true } };
  stubModule("src/lib/prisma.ts", {
    default: {
      project: {
        findFirst: async () => ({
          teamId: "team_provider_gate",
          team: { aiProviderSettings: settings },
        }),
      },
      team: {
        findUnique: async () => ({ aiProviderSettings: settings }),
      },
      teamByokApiKey: {
        findUnique: async ({ where }) =>
          where.teamId_provider.provider === "gateway"
            ? { enabled: true, ciphertext: "vck_team_provider_gate" }
            : null,
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  const { selectTaskWriterModel } = loadTs("src/app/api/ai/_lib/editorAi.ts");
  const fallback = await selectTaskWriterModel({
    sourceSelected: "openai",
    modelOptionId: "gpt-6-luna",
    projectId: 4338,
    userId: 1000,
  });
  assert.equal(fallback.provider, "claude");
  assert.equal(fallback.modelId, "claude-haiku-5.5");
  assert.equal(fallback.model.modelId, "anthropic/claude-haiku-5.5");
  assert.equal(fallback.model.config.provider, "gateway");

  settings = {
    providers: { openai: false, anthropic: false, google: false, xai: false },
  };
  await assert.rejects(
    selectTaskWriterModel({
      sourceSelected: "openai",
      modelOptionId: "gpt-6-luna",
      projectId: 4338,
      userId: 1000,
    }),
    /No AI providers are enabled for this team/,
  );

  settings = { providers: { deepseek: true } };
  const gatewayOnly = await selectTaskWriterModel({
    sourceSelected: "gateway",
    modelOptionId: "deepseek-v4.1-flash",
    projectId: 4338,
    userId: 1000,
  });
  assert.equal(gatewayOnly.provider, "gateway");
  assert.equal(gatewayOnly.modelId, "deepseek/deepseek-v4.1-flash-1214");
  assert.equal(gatewayOnly.model.config.provider, "gateway");

});

test("provider key routes a gateway catalog model direct before team and platform gateway keys", async () => {
  resetModules();
  stubPlan();
  const directKey = "sk-deepseek-team-key";
  const teamGatewayKey = "vck_team_gateway_key";
  process.env.AI_GATEWAY_API_KEY = "vck_platform_gateway_key";

  const findUniqueCalls = [];
  stubModule("src/lib/prisma.ts", {
    default: {
      project: {
        findFirst: async () => ({
          teamId: "team_direct_deepseek",
          team: { aiProviderSettings: { providers: { deepseek: true } } },
        }),
      },
      team: {
        findUnique: async () => ({
          aiProviderSettings: { providers: { deepseek: true } },
        }),
      },
      teamByokApiKey: {
        findUnique: async (args) => {
          findUniqueCalls.push(args);
          const provider = args.where.teamId_provider.provider;
          if (provider === "deepseek") {
            return { enabled: true, ciphertext: directKey };
          }
          if (provider === "gateway") {
            return { enabled: true, ciphertext: teamGatewayKey };
          }
          return null;
        },
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  const { selectTaskWriterModel } = loadTs("src/app/api/ai/_lib/editorAi.ts");
  const selected = await selectTaskWriterModel({
    sourceSelected: "gateway",
    modelOptionId: "deepseek-v4.1-flash",
    projectId: 4390,
    userId: 1000,
  });

  assert.deepEqual(
    findUniqueCalls.map((call) => call.where),
    [
      {
        teamId_provider: {
          teamId: "team_direct_deepseek",
          provider: "deepseek",
        },
      },
    ],
  );
  assert.equal(selected.model.config.provider, "openai.chat");
  assert.equal(
    selected.model.config.url({ path: "/chat/completions" }),
    "https://api.deepseek.com/chat/completions",
  );
  const headers = await selected.model.config.headers();
  assert.equal(headers.authorization, `Bearer ${directKey}`);
  assert.notEqual(headers.authorization, `Bearer ${teamGatewayKey}`);
  assert.notEqual(headers.authorization, "Bearer vck_platform_gateway_key");
});

test("task writer key lookup ignores caller teamId when project lookup resolves a different team", async () => {
  resetModules();
  stubPlan();
  const projectGatewayKey = "vck_project_team_gateway_key";
  const attackerGatewayKey = "vck_attacker_team_gateway_key";
  const projectId = 3855;
  const userId = 1000;
  const projectTeamId = "project_team";
  const callerTeamId = "attacker_team";
  const findUniqueCalls = [];

  delete process.env.AI_GATEWAY_API_KEY;
  delete process.env.AI_GATEWAY_ENABLED;

  stubModule("src/lib/prisma.ts", {
    default: {
      project: {
        findFirst: async ({ where, select }) => {
          assert.equal(where.id, projectId);
          assert.equal(select.teamId, true);
          return { teamId: projectTeamId };
        },
      },
      teamByokApiKey: {
        findUnique: async (args) => {
          findUniqueCalls.push(args);
          const teamId = args.where.teamId_provider.teamId;
          const provider = args.where.teamId_provider.provider;
          if (provider !== "gateway") return null;
          return {
            enabled: true,
            ciphertext:
              teamId === callerTeamId ? attackerGatewayKey : projectGatewayKey,
          };
        },
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });

  const { selectTaskWriterModel } = loadTs("src/app/api/ai/_lib/editorAi.ts");

  const selected = await selectTaskWriterModel({
    sourceSelected: "openai",
    modelSelected: "gpt-6.1-terra",
    modelOptionId: "gpt-6.1-terra",
    byokProviderFlags: [],
    teamId: callerTeamId,
    projectId,
    userId,
    feature: "task-writer",
  });

  assert.deepEqual(
    findUniqueCalls.map((call) => call.where),
    [
      { teamId_provider: { teamId: projectTeamId, provider: "openai" } },
      { teamId_provider: { teamId: projectTeamId, provider: "gateway" } },
      { teamId_provider: { teamId: projectTeamId, provider: "managed_gateway" } },
    ],
  );

  const headers = await selected.model.config.headers();
  assert.equal(headers.authorization, `Bearer ${projectGatewayKey}`);
  assert.notEqual(headers.authorization, `Bearer ${attackerGatewayKey}`);
});

test("custom instruction upload uses the authenticated project team over caller teamId", async () => {
  resetModules();
  stubPlan();
  const projectGatewayKey = "vck_project_team_gateway_key";
  const attackerGatewayKey = "vck_attacker_team_gateway_key";
  const projectId = 3856;
  const userId = 1000;
  const projectTeamId = "project_team";
  const callerTeamId = "attacker_team";
  const findUniqueCalls = [];
  const upsertedRows = [];
  const originalFetch = global.fetch;

  delete process.env.AI_GATEWAY_API_KEY;
  delete process.env.AI_GATEWAY_ENABLED;

  global.fetch = async () => ({
    ok: true,
    headers: { get: () => "text/plain" },
    text: async () => "Use the authenticated project team.",
  });
  stubModule("src/lib/net/fetchWithoutBrotli.ts", {
    fetchWithoutBrotli: (...args) => global.fetch(...args),
  });

  stubModule("src/lib/prisma.ts", {
    default: {
      project: {
        findFirst: async ({ where, select }) => {
          assert.equal(where.id, projectId);
          assert.equal(select.teamId, true);
          return { id: projectId, teamId: projectTeamId };
        },
      },
      teamByokApiKey: {
        findUnique: async (args) => {
          findUniqueCalls.push(args);
          const teamId = args.where.teamId_provider.teamId;
          return {
            enabled: true,
            ciphertext:
              teamId === callerTeamId ? attackerGatewayKey : projectGatewayKey,
          };
        },
      },
    },
  });
  stubModule("src/lib/crypto/byokCipher.ts", {
    decryptByokSecret: (ciphertext) => ciphertext,
  });
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {
    getProjectWhere: () => ({}),
    taskWriteAccessWhere: () => ({}),
  });
  stubModule("src/utils/controllers/turbopuffer/turbopufferHelper.ts", {
    buildCustomInstructionFileRows: (args) => [
      {
        id: `${args.projectId}:0`,
        projectId: args.projectId,
        teamId: args.teamId,
        source: args.source,
        fileName: args.fileName,
        fileType: args.fileType,
        content: args.content,
        searchText: args.content,
        chunkIndex: 0,
        updatedAt: new Date(0).toISOString(),
      },
    ],
    deleteCustomInstructionFileInTurbopuffer: async () => {},
    searchCustomInstructionFiles: async () => [],
    upsertCustomInstructionFileRowsToTurbopuffer: async (rows) => {
      upsertedRows.push(...rows);
    },
  });

  try {
    const { uploadCustomInstructionFiles } = loadTs(
      "src/app/api/ai/_lib/customInstructions.ts",
    );

    await uploadCustomInstructionFiles({
      userId,
      projectId,
      teamId: callerTeamId,
      urls: ["https://example.com/instructions.txt"],
    });
  } finally {
    global.fetch = originalFetch;
  }

  assert.deepEqual(
    findUniqueCalls.map((call) => call.where),
    [
      { teamId_provider: { teamId: projectTeamId, provider: "openai" } },
      { teamId_provider: { teamId: projectTeamId, provider: "gateway" } },
      { teamId_provider: { teamId: projectTeamId, provider: "managed_gateway" } },
      { teamId_provider: { teamId: projectTeamId, provider: "openai" } },
      { teamId_provider: { teamId: projectTeamId, provider: "claude" } },
    ],
  );
  assert.equal(upsertedRows.length, 1);
  assert.equal(upsertedRows[0].teamId, projectTeamId);
  assert.notEqual(upsertedRows[0].teamId, callerTeamId);
});

for (const [currentModel, previousModel] of [
  ["gpt-6-luna", "gpt-5.6-luna"],
  ["gpt-6.1-terra", "gpt-5.6-terra"],
]) {
test(`editor models retry unavailable ${currentModel} once before output, but not after output`, async () => {
  resetModules();
  stubPlan();
  const calls = [];
  let emitBeforeError = false;
  const retryError = { name: "RetryError", lastError: { status: 404 } };
  stubModule("src/lib/prisma.ts", { default: { userSetting: { findUnique: async () => ({ aiModelPreferences: { improveWriting: currentModel } }) } } });
  stubModule("src/utils/controllers/turbopuffer/turbopufferHelper.ts", {});
  const usageContexts = [];
  stubModule("src/utils/controllers/projects/getAllIncludes.ts", {});
  stubModule("src/app/api/ai/_lib/byokKeys.ts", {
    resolveAiFallbackCredential: async (load) => load(),
    getByokOrTeamGatewayApiKeyForModelOption: async () => "vck_test",
  });
  stubModule("src/app/api/ai/_lib/providerGate.ts", {
    filterModelOptionForTeam: (option) => option,
  });
  stubModule("src/app/api/ai/_lib/modelProvider.ts", {
    configureAiModelUsage: (_model, context) => usageContexts.push(context),
    inheritAiModelUsage: () => {},
    aiUsageProviderForCredential: () => "gateway",
    isCustomEndpointConfig: () => false,
    isVercelAiGatewayKey: (key) => key?.startsWith("vck_"),
    providerOptionsForAiModel: () => undefined,
    resolveAiModel: (_provider, modelId) => ({
      specificationVersion: "v4",
      provider: "test",
      modelId,
      supportedUrls: {},
      doGenerate: async () => {
        calls.push(modelId);
        if (modelId === currentModel) throw retryError;
        return { content: [{ type: "text", text: "OK" }], usage: { inputTokens: { total: 1 }, outputTokens: { total: 2 } } };
      },
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            calls.push(modelId);
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "response-metadata", id: modelId });
            if (modelId === currentModel) {
              if (emitBeforeError) controller.enqueue({ type: "text-delta", id: "1", text: "partial" });
              controller.enqueue({ type: "error", error: retryError });
            } else {
              controller.enqueue({ type: "text-delta", id: "1", text: "OK" });
            }
            controller.close();
          },
        }),
      }),
    }),
  });
  const { selectTaskWriterModel, selectTiptapModel } = loadTs("src/app/api/ai/_lib/editorAi.ts");
  const { selectModel } = loadTs("src/lib/ai/chatStream/models.ts");
  const { previousModelForFailedStream } = loadTs("src/app/api/ai/chat/stream/modelFallback.ts");
  const previous = previousModelForFailedStream(currentModel, retryError, false, false);
  const chatFallback = selectModel("openai", previous.model, "vck_test");
  assert.equal(chatFallback.resolvedModelId, previousModel);
  assert.equal((await chatFallback.model.doGenerate({ prompt: [] })).content[0].text, "OK");
  assert.deepEqual(calls, [previousModel]);
  calls.length = 0;
  const options = {
    modelOptionId: currentModel,
    projectId: 1,
    userId: 1,
    teamContext: { teamId: "test-team", settings: {} },
  };
  const selected = await selectTaskWriterModel(options);
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    assert.equal((await selected.model.doGenerate({ prompt: [] })).content[0].text, "OK");
    assert.deepEqual(calls, [currentModel, previousModel]);
    assert.equal(selected.modelId, previousModel);
    assert.deepEqual(warnings[0], ["[ai-model-fallback] falling back", { model: currentModel, fallback: previousModel, status: "404" }]);
    calls.length = 0;
    const editor = await selectTiptapModel(options);
    await editor.model.doGenerate({ prompt: [] });
    assert.deepEqual(calls, [currentModel, previousModel]);
    assert.equal(editor.modelId, previousModel);
    assert.equal(usageContexts.at(-1).feature, "editor");
    calls.length = 0;
    const streaming = await selectTaskWriterModel(options);
    const { stream } = await streaming.model.doStream({ prompt: [] });
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    assert.deepEqual(calls, [currentModel, previousModel]);
    assert.deepEqual(chunks.map((chunk) => chunk.type), ["stream-start", "response-metadata", "text-delta"]);
    assert.equal(chunks.filter((chunk) => chunk.type === "stream-start").length, 1);
    assert.equal(chunks.find((chunk) => chunk.type === "response-metadata").id, previousModel);
    assert.equal(streaming.modelId, previousModel);
    calls.length = 0;
    emitBeforeError = true;
    const partial = await selectTaskWriterModel(options);
    const partialChunks = [];
    for await (const chunk of (await partial.model.doStream({ prompt: [] })).stream) {
      partialChunks.push(chunk);
    }
    assert.deepEqual(calls, [currentModel]);
    assert.deepEqual(partialChunks.map((chunk) => chunk.type), ["stream-start", "response-metadata", "text-delta", "error"]);
  } finally {
    console.warn = originalWarn;
  }
});
}
