const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const refusal = (name) => new Error(`${name} failed`);
const defaultOption = { id: "default-option", modelKey: "gpt-6-luna" };
const autoOption = { id: "auto-option", modelKey: "gpt-6.2-sol" };
const sonnetOption = { id: "sonnet-option", modelKey: "claude-sonnet-5-6" };

function harness({ held = [], picker = null, plan = "Pro", option = defaultOption } = {}) {
  const started = [];
  const gates = {};
  const seen = {};
  const lookup = (name, value) => (...args) => {
    started.push(name);
    seen[name] = args;
    if (!held.includes(name)) return Promise.resolve(value);
    gates[name] = Promise.withResolvers();
    return gates[name].promise;
  };
  const selectionFromModelOption = (modelOption) => ({ provider: "openai", model: "gpt-6-luna", modelOption });
  const { selectTaskWriterModel } = loadModule("src/app/api/ai/_lib/editorAi.ts", {
    ai: {},
    "next/headers": {},
    "@/lib/prisma": { default: {} },
    "./editorAiPrompts": {},
    "./modelProviderEditorSelection": {
      selectionFromModelOption,
      getPersonalModelOptionId: lookup("personal", "saved-choice"),
      nativeSearchForSelection: lookup("nativeSearch", true),
      gatewayTagsForLookup: () => ({}),
      defaultModelSelection: (...args) => {
        seen.selection = args;
        return selectionFromModelOption(option);
      },
    },
    "@/app/api/ai/_lib/planGate": {
      storePlanIdForProject: lookup("plan", plan),
      haiku55ModelEnabled: lookup("flag", true),
      assertModelAllowedForPlan: lookup("planCheck"),
    },
    "@/app/api/ai/_lib/autoModel": {
      isAutoRequest: () => false,
      autoModelEnabled: async () => false,
      autoForcedProvider: lookup("forced", null),
      pickAutoModelOption: (context) => {
        seen.autoPick = context;
        return autoOption;
      },
    },
    "@/app/api/ai/_lib/byokKeys": {
      resolveAutoFundingContext: lookup("funding", { payer: "hypertask", byokProviderFlags: [] }),
      getAiDefaultModelContext: async () => ({ hasByok: false }),
      getByokOrTeamGatewayApiKeyForModelOption: async () => "team-key",
    },
    "@/app/api/ai/_lib/aiFunding": {
      createOpenAiWebSearchTool: () => "search-tool",
      isPlatformAnthropicCredential: () => false,
      isCustomerPaidCredential: () => false,
    },
    "@/app/api/ai/_lib/modelProvider": {
      aiUsageProviderForCredential: () => "openai",
      configureAiModelUsage: () => {},
      isCustomEndpointConfig: () => false,
      isVercelAiGatewayKey: () => false,
      providerOptionsForAiModel: () => ({}),
      resolveAiModel: () => ({}),
    },
    "@/lib/aiModelOptions": {
      preferredAiModelOption: defaultOption,
      getDefaultAiModelOptionForPlan: () => defaultOption,
      getAiModelOptionById: () => undefined,
      isLunaBlockedForPlan: () => false,
      isGrokGemini4ModelKey: () => false,
      resolveHaikuModelId: (id) => id,
    },
    "@/app/api/ai/_lib/providerGate": { filterModelOptionForTeam: (value) => value },
    "@/lib/taskWriterPickerAuto": { taskWriterPickerOption: () => picker },
    "@/lib/systemModelLadder": { getAiFeatureModelOverride: () => null },
    "@/lib/aiProviders": { resolveTeamProviderEnabled: () => true },
    "@/app/api/ai/_lib/tokenPassOrder": { tokenPassModelsForSettings: () => [] },
    "@/app/api/ai/chat/stream/modelFallback": { previousModelForFailedStream: () => null },
    "@/app/api/ai/_lib/sharedAllowance": {},
    "@/app/api/ai/_lib/customInstructions": {},
    "@/app/api/ai/_lib/taskWriterPrompt": {},
    "@/app/api/ai/_lib/taskWriterBoardResearch": {},
    "@/utils/controllers/turbopuffer/turbopufferHelper": {},
  });
  const pending = selectTaskWriterModel({
    aiFeature: "taskWriter",
    projectId: 15,
    userId: 7,
    teamContext: { teamId: "team-1", settings: {} },
  });
  return { started, gates, seen, pending };
}

test("plan, flag and saved choice lookups start together and feed the selection", async () => {
  const { started, gates, seen, pending } = harness({ held: ["plan", "flag", "personal"] });
  await tick();
  assert.deepEqual([...started].sort(), ["flag", "personal", "plan"]);
  assert.deepEqual(seen.plan, [undefined, "team-1"]);
  assert.deepEqual(seen.flag, [7]);
  assert.deepEqual(seen.personal, [7, "team-1", "taskWriter"]);
  gates.personal.resolve("saved-choice");
  gates.flag.resolve(true);
  await tick();
  assert.equal(seen.selection, undefined);
  gates.plan.resolve("Pro");
  assert.equal((await pending).modelId, "gpt-6-luna");
  assert.equal(seen.selection[2], "saved-choice");
  assert.equal(seen.selection[5], true);
});

test("plan, flag and saved choice failures keep their original order", async () => {
  const values = { plan: "Pro", flag: true, personal: null };
  for (const failures of [["personal", "flag", "plan"], ["personal", "flag"], ["personal"]]) {
    const { gates, pending } = harness({ held: ["plan", "flag", "personal"] });
    await tick();
    for (const name of failures) gates[name].reject(refusal(name));
    for (const name of Object.keys(values)) gates[name].resolve(values[name]);
    await assert.rejects(pending, { message: `${failures.at(-1)} failed` });
  }
});

test("an Auto pick starts funding and forced provider lookups together", async () => {
  const { started, gates, seen, pending } = harness({ held: ["funding", "forced"], picker: "auto" });
  await tick();
  assert.deepEqual(started.slice(-2).sort(), ["forced", "funding"]);
  gates.forced.resolve("claude");
  await tick();
  assert.equal(seen.autoPick, undefined);
  gates.funding.resolve({ payer: "customer", byokProviderFlags: [] });
  await pending;
  assert.equal(seen.autoPick.payer, "customer");
  assert.equal(seen.autoPick.forcedProvider, "claude");
  assert.equal(seen.planCheck[1], autoOption);
});

test("an Auto pick reports the funding failure ahead of the forced provider failure", async () => {
  const { gates, pending } = harness({ held: ["funding", "forced"], picker: "auto" });
  await tick();
  gates.forced.reject(refusal("forced"));
  gates.funding.reject(refusal("funding"));
  await assert.rejects(pending, { message: "funding failed" });
});

test("the plan check and native search lookup start together", async () => {
  const { started, gates, seen, pending } = harness({ held: ["planCheck", "nativeSearch"] });
  await tick();
  assert.deepEqual(started.slice(-2).sort(), ["nativeSearch", "planCheck"]);
  assert.deepEqual(seen.planCheck, [15, defaultOption, "team-1", "team-key"]);
  assert.deepEqual(seen.nativeSearch, ["openai", "team-key", "team-1"]);
  gates.nativeSearch.resolve(true);
  gates.planCheck.resolve();
  assert.deepEqual((await pending).tools, { web_search: "search-tool" });
});

test("a plan refusal surfaces ahead of a native search failure", async () => {
  const { gates, pending } = harness({ held: ["planCheck", "nativeSearch"] });
  await tick();
  gates.nativeSearch.reject(refusal("nativeSearch"));
  gates.planCheck.reject(refusal("planCheck"));
  await assert.rejects(pending, { message: "planCheck failed" });
});

test("Sonnet on the Free plan still skips the plan check", async () => {
  const { started, pending } = harness({ plan: "Free", option: sonnetOption });
  await pending;
  assert.equal(started.includes("planCheck"), false);
  assert.equal(started.includes("nativeSearch"), true);
});
