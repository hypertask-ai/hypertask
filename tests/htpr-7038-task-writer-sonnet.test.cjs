const assert = require("node:assert/strict");
const path = require("node:path");
const ai = require("ai");
const { createAiFundingStub } = require("./helpers/ai-funding-stub.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");
const { withModelProviderModules } = require("./helpers/model-provider-modules.cjs");
const root = path.resolve(__dirname, "..");
const load = require("jiti")(__filename, { alias: { "@": path.join(root, "src") }, fsCache: false });
const catalog = load(path.join(root, "src/lib/aiModelOptions.ts"));
const providers = load(path.join(root, "src/lib/aiProviders.ts"));
const ladder = load(path.join(root, "src/lib/systemModelLadder.ts"));
const keys = load(path.join(root, "src/lib/flags/keys.ts"));
const policy = load(path.join(root, "src/lib/aiAllowancePolicy.ts"));
const fallback = load(path.join(root, "src/app/api/ai/chat/stream/modelFallback.ts"));
const userId = 1000;
const projectId = 7038;
const teamId = "fixture-team";
const sharedKey = "vck_fixture_shared";
const managedKey = "vck_fixture_managed";
const teamKey = "fixture-team-anthropic";
const agentKey = "fixture-agent-anthropic";
const output = "<p>Draft</p>";

function moduleWithStubs(file, stubs) {
  stubs = { "@/lib/taskWriterPickerAuto": load(path.join(root, "src/lib/taskWriterPickerAuto.ts")), "@/app/api/ai/_lib/skillAccess": { AccountSkillAccessError: class extends Error {} }, "@/lib/flags/definitions/htpr-9019-saved-model-auto": { HTPR_9019_SAVED_MODEL_AUTO_FLAG: "htpr-9019-saved-model-auto" }, "@/app/api/ai/_lib/autoModel": { autoModelEnabled: async () => false, isAutoRequest: () => false, chatStepUp: () => 0, pickAutoModelOption: () => null }, "@/lib/ai/modelFundingGuard": { fallbackRunsOnOurOwnGatewayKey: () => false }, ...stubs };
  if (!stubs["@/app/api/ai/_lib/aiFunding"]) stubs["@/app/api/ai/_lib/aiFunding"] = createAiFundingStub(stubs);
  const processStub = { env: { AI_GATEWAY_API_KEY: sharedKey } };
  const requireModule = withModelProviderModules((id) => stubs[id] ?? (id.startsWith("@/") || id.startsWith("./") ? {} : require(id)), { process: processStub, performance, setTimeout, clearTimeout, ReadableStream, Response, TextEncoder, Error });
  const stubProxy = new Proxy(stubs, {
    has: () => true,
    get: (target, id) => id in target ? target[id] : requireModule(id),
    getOwnPropertyDescriptor: (target, id) => {
      const value = id in target ? target[id] : requireModule(id);
      return value === undefined && !(id in target) ? undefined : { value, enumerable: true, configurable: true, writable: true };
    },
  });
  return loadModule(file, stubProxy, { globals: {
    process: processStub,
    performance, setTimeout, clearTimeout, ReadableStream, Response, TextEncoder, Error,
    console: { log() {}, info() {}, warn() {}, error() {} },
  } });
}

function harness({ savedAuto = false, plan = "Free", saved = null, teamByok = false, agentByok = false, agentId = null, unavailable = false, settings = {}, haiku = false, failFirst = false } = {}) {
  const checks = [], calls = [], reservations = [], agentLookups = [], usage = [], observations = [];
  let preferenceReads = 0;
  const flags = { isFeatureEnabled: async (key, id) => {
    checks.push([key, id]);
    assert.notEqual(key, "htpr-7038-task-writer-sonnet");
    if (key === "htpr-9019-saved-model-auto") return savedAuto;
    return false;
  } };
  const prisma = { __esModule: true, default: {
    project: {
      findFirst: async () => ({ id: projectId, teamId, team: { aiProviderSettings: settings } }),
      findUnique: async () => ({ team: { id: teamId, subscriptionPlan: [{ priceId: plan, subscriptionStatus: "active" }] } }),
    },
    team: { findUnique: async () => ({ id: teamId, subscriptionPlan: [{ priceId: plan, subscriptionStatus: "active" }] }) },
    teamByokApiKey: { findUnique: async ({ where }) => {
      const provider = where.teamId_provider.provider;
      const credential = provider === "claude" && teamByok ? teamKey
        : provider === "managed_gateway" && ["Pro", "AI"].includes(plan) ? managedKey : null;
      return credential ? { enabled: true, ciphertext: credential } : null;
    } },
    agentByokApiKey: { findUnique: async ({ where }) => {
      agentLookups.push(where.agentId_provider);
      return agentByok && where.agentId_provider.provider === "claude" ? { enabled: true, ciphertext: agentKey } : null;
    } },
    userSetting: { findUnique: async () => {
      preferenceReads += 1;
      return { aiModelPreferences: saved ? { taskWriter: saved, writeWithAi: saved, improveWriting: saved } : null };
    } },
    taskTemplate: { findMany: async () => [] },
    label: { findMany: async () => [] },
    customField: { findMany: async () => [] },
    aI_Custom_Instructions: { findFirst: async () => null },
  } };
  const planGate = moduleWithStubs("src/app/api/ai/_lib/planGate.ts", {
    "@/lib/prisma": prisma, "@/lib/flags": flags, "@/lib/flags/keys": keys,
    "@/lib/aiModelOptions": catalog,
    "@/lib/internalCompTeams": { isInternalCompTeam: () => false },
    "@/lib/teamComp": { applyTeamComp: (_team, value) => value },
    "@/lib/subscriptionAccess": { pickEntitlingSubscriptionRow: (rows) => rows[0], subscriptionStatusGrantsAccess: () => true },
    "@/lib/planFromStripePriceId": { planKindFromStripePriceId: (priceId) => ({ storePlanId: priceId }) },
  });
  const gate = { ...planGate, storePlanIdForProject: async () => plan };
  const factory = (provider, credential) => {
    const modelFactory = (modelId) => {
      const observe = (params) => {
        calls.push({ provider, credential, modelId, params });
        if (failFirst && calls.length === 1) throw Object.assign(new Error("Fixture first call unavailable"), { status: 404 });
        if (unavailable && /sonnet-5[.-]5/.test(modelId)) throw Object.assign(new Error("Fixture model unavailable"), { status: 404 });
      };
      return {
        specificationVersion: "v4", provider, modelId, supportedUrls: {},
        doGenerate: async (params) => {
          observe(params);
          return { content: [{ type: "text", text: output }], usage: { inputTokens: { total: 10 }, outputTokens: { total: 2 } }, finishReason: { unified: "stop" } };
        },
        doStream: async (params) => {
          observe(params);
          return { stream: new ReadableStream({ start(controller) {
            controller.enqueue({ type: "text-delta", id: "fixture", delta: output });
            controller.close();
          } }) };
        },
      };
    };
    return Object.assign(modelFactory, { chat: modelFactory, tools: { webSearch: () => ({}), webSearch_20250305: () => ({}) } });
  };
  const providerStubs = {
    "@ai-sdk/anthropic": { createAnthropic: ({ apiKey }) => factory("anthropic", apiKey) },
    "@ai-sdk/openai": { createOpenAI: ({ apiKey }) => factory("openai", apiKey) },
    "@openrouter/ai-sdk-provider": { createOpenRouter: ({ apiKey }) => factory("openrouter", apiKey) },
  };
  const modelApi = moduleWithStubs("src/app/api/ai/_lib/modelProvider.ts", {
    "./tokenPassFallback": { createTokenPassFallbackMiddleware: () => ({ specificationVersion: "v4" }) },
    ...providerStubs,
    ai: { ...ai, createGateway: ({ apiKey }) => factory("gateway", apiKey) },
    "@/lib/aiModelOptions": catalog, "@/lib/aiProviders": providers,
    "@/app/api/ai/_lib/planGate": gate,
    "@vercel/functions": { waitUntil: (promise) => observations.push(promise) },
    "./aiUsage": { logAiUsage: async (record) => { usage.push(record); } },
    "@/lib/ai/prompts/registry": { identifyPrompt: () => ({ promptId: "fixture", promptVersion: "1" }) },
    "@/lib/telemetry/aiChatObservability": { recordAiChatTurn: async () => {} },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/lib/aiAllowancePolicy": policy,
    "@/lib/aiUsageClassification": load(path.join(root, "src/lib/aiUsageClassification.ts")),
    "@/lib/ai/customEndpoint": load(path.join(root, "src/lib/ai/customEndpoint.ts")),
    "@/app/api/ai/_lib/sharedAllowance": {
      gatewayCatalogModelSlug: (id) => id,
      sharedAiAllowanceErrorMessage: () => null,
      teamAllowanceSnapshot: async () => null,
      createSharedAllowanceMiddleware: ({ allowanceUsd, modelSlug }) => {
        reservations.push({ allowanceUsd, modelSlug });
        return { specificationVersion: "v4" };
      },
    },
  });
  const byok = moduleWithStubs("src/app/api/ai/_lib/byokKeys.ts", {
    "@/lib/flags": flags,
    "./planAllowancePolicy": { teamPlanAllowanceEnabled: async () => false },
    "@/lib/prisma": prisma, "@/lib/aiModelOptions": catalog, "@/lib/aiProviders": providers,
    "@/lib/crypto/byokCipher": { decryptByokSecret: (value) => value },
    "@/app/api/ai/_lib/modelProvider": modelApi,
    "@/app/api/ai/_lib/planGate": gate,
    "@/app/api/ai/_lib/managedGatewayKeys": { MANAGED_TEAM_GATEWAY_PROVIDER: "managed_gateway" },
    "@/app/api/ai/chat/stream/modelFallback": fallback,
  });
  const providerGate = moduleWithStubs("src/app/api/ai/_lib/providerGate.ts", {
    "@/lib/prisma": prisma, "@/lib/aiModelOptions": catalog, "@/lib/aiProviders": providers,
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: () => ({}) },
  });
  const editor = moduleWithStubs("src/app/api/ai/_lib/editorAi.ts", {
    ...providerStubs,
    "./editorAiPrompts": load(path.join(root, "src/app/api/ai/_lib/editorAiPrompts.ts")),
    "@/app/api/ai/_lib/autoModel": { autoForcedProvider: async () => null, autoModelEnabled: async () => savedAuto, isAutoRequest: (id) => id?.trim() === catalog.AUTO_MODEL_OPTION_ID, pickAutoModelOption: () => savedAuto ? catalog.getAiModelOptionById("gpt-6-luna") : null },
    "@/lib/ai/htpr7038ModelReset": { ensureHtpr7038ModelReset: async () => "disabled" },
    "@/lib/prisma": prisma, "@/lib/flags": flags, "@/lib/flags/keys": keys,
    "@/lib/aiModelOptions": catalog, "@/lib/aiProviders": providers, "@/lib/systemModelLadder": ladder,
    "@/lib/aiModelPreferences": load(path.join(root, "src/lib/aiModelPreferences.ts")),
    "@/app/api/ai/_lib/modelProvider": modelApi,
    "@/app/api/ai/_lib/tokenPassOrder": load(path.join(root, "src/app/api/ai/_lib/tokenPassOrder.ts")),
    "@/app/api/ai/_lib/planGate": gate, "@/app/api/ai/_lib/byokKeys": byok,
    "@/app/api/ai/_lib/providerGate": providerGate,
    "@/app/api/ai/_lib/promptCache": { cachedInstructionsForUser: async (_userId, args) => `${args.fixed}${args.suffix ?? ""}` },
    "@/app/api/ai/chat/stream/modelFallback": fallback,
    "@/app/api/ai/_lib/sharedAllowance": { sharedAiAllowanceErrorMessage: () => null },
  });
  const run = moduleWithStubs("src/app/api/ai/_lib/taskWriterRun.ts", {
    "@/lib/rag/authorizeIndexedRows": { authorizeIndexedRows: async (taskRows, commentRows, principal) => {
      assert.equal(principal?.teamScope == null, true);
      return { taskRows, commentRows };
    } },
    "@/lib/prisma": prisma, "@/lib/flags": flags,
    "@/lib/systemModelLadder": ladder,
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/app/api/ai/_lib/editorAi": {
      ...editor,
      createTaskAuthoringStyle: () => "Fixture authoring style",
      retrieveTaskWriterContext: async () => "",
      createTaskWriterPromptParts: () => ({ instructions: "Fixture", input: "Fixture" }),
      createTaskWriterUserContent: () => "Fixture",
    },
    "@/app/api/ai/_lib/providerGate": providerGate,
    "@/app/api/ai/_lib/promptCache": { cachedInstructionsForUser: async (_userId, args) => `${args.fixed}${args.suffix ?? ""}` },
    "@/app/api/ai/_lib/skills": { resolveSkills: async (text) => ({ cleanedText: text, skills: [] }) },
    "@/app/api/ai/_lib/currentTaskContext": { loadCurrentTaskContext: async () => "", resolveAiUsageTaskId: async () => null },
    "@/app/api/ai/_lib/taskWriterPrompt": { formatTaskWriterRetrievedContext: () => "", createTaskWriterSystemPromptTemplate: () => "Fixture" },
    "@/app/api/ai/_lib/taskWriterBoardResearch": { buildTaskWriterRetrievalQuery: ({ prompt }) => prompt, formatRelatedTicketCandidates: () => "", formatStyleExamples: () => "", formatBoardVocabulary: () => "", TASK_WRITER_BOARD_RESEARCH_WEB_RULES: "", TASK_WRITER_RELATED_CANDIDATE_LIMIT: 8, TASK_WRITER_STYLE_EXAMPLE_LIMIT: 3 },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { searchTasks: async () => [] },
    "@/app/api/ai/_lib/boardTemplateContext": { BOARD_TEMPLATE_LIMIT: 10 },
    "@/lib/ai/prompts/registry": load(path.join(root, "src/lib/ai/prompts/registry.ts")),
    "@/lib/ai/taskWriterBrainLabels": load(path.join(root, "src/lib/ai/taskWriterBrainLabels.ts")),
    "@/app/api/ai/_lib/customInstructions": { loadCustomInstructionText: async () => "" },
    "@/lib/ai/taskWriterUrgency": load(path.join(root, "src/lib/ai/taskWriterUrgency.ts")),
  });
  const inference = {
    generateText: async (args) => {
      const result = await args.model.doGenerate({ prompt: [], providerOptions: args.providerOptions, maxOutputTokens: args.maxOutputTokens });
      return { text: result.content[0].text };
    },
    streamText: (args) => ({ textStream: (async function* () {
      const result = await args.model.doStream({ prompt: [], providerOptions: args.providerOptions, maxOutputTokens: args.maxOutputTokens });
      const reader = result.stream.getReader();
      for (let item = await reader.read(); !item.done; item = await reader.read()) yield item.value.delta;
    })() }),
  };
  const routeStubs = {
    "@/app/api/ai/_lib/sharedAllowance": { sharedAiAllowanceErrorMessage: () => null },
    ai: inference, "next/server": { NextResponse: { json: Response.json } },
    "@/app/api/ai/_lib/editorAi": editor,
    "@/app/api/ai/_lib/modelProvider": modelApi,
    "@/app/api/ai/_lib/taskWriterRun": run,
    "@/lib/auth/desktopCliTokenUser": { getDesktopCliTokenUser: async () => null, logDesktopCliAuthorization() {} },
    "@/app/api/ai/_lib/requestUser": { getAiRequestUser: async () => ({ id: userId }) },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (handler) => handler,
      reportServerFault: () => {},
      validateMcpRouteAuth: async () => ({ user: { id: userId }, agentId }),
      checkMcpRouteRateLimit: async () => null,
    },
    "@/app/api/ai/_lib/taskWriterProperties": { ...load(path.join(root, "src/app/api/ai/_lib/taskWriterProperties.ts")), extractTaskWriterProperties: (description) => ({ title: "Fixture", description }), hasUsableTaskWriterDraft: () => true },
    "@/lib/ai/taskWriterDuplicateGuard": { taskTitleFromBrief: () => "Fixture" },
    "@/lib/errors/reportError": { reportError: async () => {} },
  };
  routeStubs["@/app/api/ai/_lib/taskWriterDraft"] = moduleWithStubs("src/app/api/ai/_lib/taskWriterDraft.ts", {
    ...routeStubs,
    "./modelProvider": modelApi,
    "./editorAi": editor,
    "./taskWriterRun": run,
    "./taskWriterProperties": routeStubs["@/app/api/ai/_lib/taskWriterProperties"],
    "@/lib/ai/taskWriterCustomFields": {
      readTaskWriterCustomFields: (html) => ({ html, customFields: [] }),
      validateTaskWriterCustomFields: (_definitions, values) => values,
    },
  });
  const routes = {
    app: moduleWithStubs("src/app/api/ai/task-writer/route.ts", routeStubs),
    mcp: moduleWithStubs("src/app/api/mcp/ai/task-writer/route.ts", routeStubs),
  };
  const post = async (kind, mode = "task_writer") => {
    const body = kind === "mcp" ? { project_id: projectId, prompt: "Fixture", mode }
      : mode === "task_writer" ? { projectId, PROMPT: "Fixture", aiMode: "AiTaskWriter" }
      : { projectId, PROMPT: "Fixture", aiMode: "WriteWithAI", modelOptionId: "claude-opus-5-5-thinking", modelSelected: "claude-opus-5.5" };
    const response = await routes[kind].POST({ json: async () => body });
    const content = await response.text();
    await Promise.all(observations);
    return { status: response.status, content };
  };
  return { post, editor, gate, checks, calls, reservations, agentLookups, usage, preferenceReads: () => preferenceReads };
}

async function main() {
  for (const feature of ["taskWriter", "writeWithAi", "improveWriting"]) {
    for (const [saved, modelOptionId, teamModel, expected] of [
      ["auto", undefined, false, /gpt-6-luna$/],
      ["claude-opus-5-5-thinking", "auto", false, /gpt-6-luna$/],
      ["auto", "claude-opus-5-5-thinking", false, /claude-opus-5[.-]6$/],
      ["claude-opus-5-5-thinking", undefined, false, /claude-opus-5[.-]6$/],
      ["auto", "auto", true, /gpt-6-luna$/],
      ["auto", "claude-opus-5-5-thinking", true, feature === "taskWriter" ? /claude-opus-5[.-]6$/ : /gpt-6-luna$/],
    ]) {
      const settings = teamModel ? { featureModels: { [feature]: "claude-haiku-5-5" } } : {};
      const h = harness({ plan: "Pro", savedAuto: true, saved, settings });
      assert.match((await h.editor.selectTaskWriterModel({ userId, projectId, aiFeature: feature, modelOptionId })).modelId, expected);
    }
  }
  assert.equal(catalog.isPremiumAiModelDefinition(catalog.getAiModelDefinition("claude-sonnet-5-6")), true);
  for (const kind of ["app", "mcp"]) {
    for (const plan of ["Free", "BYOK", "Pro", "AI"]) {
      for (const saved of [null, "claude-opus-5-5-thinking", "gpt-6.1-sol-high", "custom-endpoint"]) {
        const h = harness({ plan, saved });
        assert.equal((await h.post(kind)).status, 200);
        const call = h.calls.at(-1);
        assert.equal(call.modelId, "anthropic/claude-sonnet-5.6");
        assert.equal(call.params.providerOptions.anthropic.thinking.type, "adaptive");
        assert.equal(call.params.providerOptions.anthropic.effort, "medium");
        assert.equal(h.preferenceReads(), 0);
        assert.ok(h.usage.length > 0);
        assert.equal(h.usage.at(-1).userId, userId);
        assert.equal(h.usage.at(-1).feature, "task-writer");
        if (kind === "mcp") assert.equal(h.usage.at(-1).totalTokens, 12);
        assert.equal(h.reservations.at(-1).allowanceUsd, ["Free", "BYOK"].includes(plan) ? policy.FREE_TEAM_AI_ALLOWANCE_USD : policy.PAID_TEAM_AI_ALLOWANCE_USD);
      }
    }
    const teamCredential = harness({ plan: "Pro", saved: "claude-opus-5-5-thinking", teamByok: true });
    assert.equal((await teamCredential.post(kind)).status, 200);
    assert.equal(teamCredential.calls.at(-1).modelId, "claude-sonnet-5-6");
    assert.equal(teamCredential.calls.at(-1).params.providerOptions.anthropic.effort, "medium");
    assert.equal(teamCredential.calls.at(-1).credential, teamKey);
    assert.equal(teamCredential.reservations.length, 0);
    const newDefault = harness({ haiku: true });
    assert.equal((await newDefault.post(kind)).status, 200);
    assert.equal(newDefault.calls.at(-1).modelId, "anthropic/claude-sonnet-5.6");
    for (const teamByok of [false, true]) {
      const h = harness({ plan: "Pro", teamByok, failFirst: true });
      const result = await h.post(kind);
      assert.equal(result.status, 200);
      assert.ok(result.content.includes(output));
      assert.equal(h.calls.length, 2);
      assert.equal(h.calls[1].modelId, teamByok ? "claude-sonnet-5-6" : "anthropic/claude-sonnet-5.6");
      assert.equal(h.calls[1].credential, teamByok ? teamKey : managedKey);
      assert.equal(h.calls[1].params.providerOptions.anthropic.effort, "medium");
    }
    const disabledProvider = harness({ settings: { providers: { anthropic: false } } });
    assert.equal((await disabledProvider.post(kind)).status, 200);
    assert.ok(!disabledProvider.calls.at(-1).modelId.includes("sonnet"));
    const comment = harness({ plan: "Pro", saved: "claude-opus-5-5-thinking" });
    assert.equal((await comment.post(kind, "write_with_ai")).status, 200);
    assert.equal(comment.calls.at(-1).modelId, "anthropic/claude-opus-5.6");
    const disabledFeature = harness({ settings: { featureToggles: { taskWriter: false } } });
    assert.equal((await disabledFeature.post(kind)).status, 403);
    assert.equal(disabledFeature.calls.length, 0);
  }
  const agentCredential = harness({ plan: "Pro", teamByok: true, agentByok: true, agentId: "fixture-agent" });
  assert.equal((await agentCredential.post("mcp")).status, 200);
  assert.equal(agentCredential.calls.at(-1).credential, agentKey);
  assert.ok(agentCredential.agentLookups.some((lookup) => lookup.agentId === "fixture-agent" && lookup.provider === "claude"));
  assert.equal(agentCredential.reservations.length, 0);
  const agentWithoutKey = harness({ plan: "Pro", teamByok: true, agentId: "fixture-agent" });
  assert.equal((await agentWithoutKey.post("mcp")).status, 200);
  assert.equal(agentWithoutKey.calls.at(-1).credential, teamKey);
  const agentFallback = harness({ plan: "Pro", agentByok: true, agentId: "fixture-agent", failFirst: true });
  assert.equal((await agentFallback.post("mcp")).status, 200);
  assert.equal(agentFallback.calls[1].modelId, "claude-sonnet-5-6");
  assert.equal(agentFallback.calls[1].credential, agentKey);
  assert.ok(agentFallback.usage.length > 0);
  assert.ok(agentFallback.usage.every((row) => row.userId === userId && row.agentId === "fixture-agent"));
  for (const teamByok of [false, true]) {
    const retried = harness({ plan: "Pro", teamByok, failFirst: true });
    assert.equal((await retried.post("app")).status, 200);
    assert.equal(retried.calls.length, 2);
    assert.equal(retried.calls[1].modelId, retried.calls[0].modelId);
    assert.equal(retried.calls[1].credential, retried.calls[0].credential);
    assert.match(retried.calls[1].modelId, /claude-sonnet-5[.-]5$/);
    const failing = harness({ plan: "Pro", teamByok, unavailable: true });
    await failing.post("app").catch(() => null);
    assert.ok(failing.calls.length >= 1);
    assert.ok(failing.calls.every((call) => /claude-sonnet-5[.-]5$/.test(call.modelId)), failing.calls.map((call) => call.modelId).join());
  }
  const { createAnthropic } = require("@ai-sdk/anthropic");
  const model = createAnthropic({ apiKey: "fixture-sdk", fetch: async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.model, "claude-sonnet-5-6");
    assert.equal(body.thinking.type, "adaptive");
    assert.equal(body.output_config.effort, "medium");
    return Response.json({ id: "fixture", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [{ type: "text", text: output }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } });
  } })("claude-sonnet-5-5");
  const built = harness({ plan: "Pro", teamByok: true });
  await built.post("mcp");
  await model.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "Fixture" }] }], maxOutputTokens: 16000, providerOptions: built.calls[0].params.providerOptions });
  console.log("HTPR-7038 task writer verification passed");
}
main().catch((error) => {
  console.error(`HTPR-7038 task writer verification failed (${error.name})`);
  if (typeof error.actual === "number" && typeof error.expected === "number") console.error(`Expected ${error.expected}, received ${error.actual}`);
  console.error(String(error.stack).split("\n").filter((line) => /^\s+at /.test(line)).join("\n"));
  process.exitCode = 1;
});
