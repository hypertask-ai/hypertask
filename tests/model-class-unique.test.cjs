const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const load = require("jiti")(__filename, {
  alias: { "@": path.join(root, "src") },
  fsCache: false,
});
const catalog = load(path.join(root, "src/lib/aiModelOptions.ts"));
const { buildComposerConfig } = load(path.join(root, "src/app/api/android/ai/composer/config.ts"));

function assertUniqueModelClasses(options, isVisible = () => true, getDefinition = catalog.getAiModelDefinition) {
  const keysByClass = new Map();
  for (const option of options.filter(isVisible)) {
    const definition = getDefinition(option.modelKey);
    assert.ok(definition, `Missing definition for ${option.modelKey}`);
    assert.equal(typeof definition.modelClass, "string", `Missing modelClass for ${option.modelKey}`);
    assert.ok(definition.modelClass.trim(), `Empty modelClass for ${option.modelKey}`);
    const keys = keysByClass.get(definition.modelClass) ?? new Set();
    keys.add(option.modelKey);
    keysByClass.set(definition.modelClass, keys);
  }
  for (const [modelClass, keys] of keysByClass) {
    assert.ok(
      keys.size <= 1,
      `One AI model per class violated: ${modelClass} has visible model keys ${[...keys].join(", ")}`,
    );
  }
}

test("every model definition has a non-empty modelClass, including hidden models", () => {
  for (const definition of catalog.aiModelDefinitions) {
    assert.equal(typeof definition.modelClass, "string", `Missing modelClass for ${definition.key}`);
    assert.ok(definition.modelClass.trim(), `Empty modelClass for ${definition.key}`);
  }
  assert.equal(catalog.getAiModelDefinition("claude-haiku-4.5"), undefined);
  assert.equal(catalog.getAiModelDefinition("claude-haiku-5-5").modelClass, "claude-haiku");
  assert.equal(catalog.getAiModelDefinition("kimi-k2.5").modelClass, "kimi-k2.5-free");
  assert.equal(catalog.getAiModelDefinition("kimi-k3.1-pro").modelClass, "kimi-k3");
  assert.equal(catalog.getAiModelDefinition("gemini-4-argon").modelClass, "gemini-argon");
  assert.equal(catalog.getAiModelDefinition("grok-4.7").modelClass, "grok");
});

for (const haiku55Enabled of [true]) {
  const state = `haiku55Enabled=${haiku55Enabled}`;
  test(`one model per class in every picker with ${state}`, () => {
    const isVisible = (option) => catalog.isAiModelOptionVisible(option, haiku55Enabled);
    const visibleOptions = catalog.aiModelOptions.filter(isVisible);
    assertUniqueModelClasses(catalog.aiModelOptions, isVisible);
    assert.equal(visibleOptions.some((option) => option.modelKey === "claude-haiku-4.5"), !haiku55Enabled);
    assert.equal(visibleOptions.some((option) => option.modelKey === "claude-haiku-5-5"), haiku55Enabled);
    const quickIds = haiku55Enabled
      ? ["claude-haiku-5-5", ...catalog.MOBILE_AI_CHAT_QUICK_MODEL_IDS]
      : catalog.MOBILE_AI_CHAT_QUICK_MODEL_IDS;
    assertUniqueModelClasses(visibleOptions.filter((option) => quickIds.includes(option.id)));

    for (const storePlanId of ["Free", "Pro", "AI", "BYOK"]) {
      for (const customEndpointConfigured of [false, true]) {
        for (const hasByok of [false, true]) {
          const providersWithByok = new Set(hasByok
            ? catalog.aiModelDefinitions.map((definition) => definition.provider)
            : []);
          const config = buildComposerConfig({
            settings: {}, storePlanId, customEndpointConfigured,
            providersWithByok, haiku55Enabled,
          });
          const options = config.models.map((model) => {
            const option = catalog.aiModelOptions.find((candidate) => candidate.id === model.id);
            assert.ok(option, `Unknown picker model ${model.id}`);
            return option;
          });
          assertUniqueModelClasses(options);
          if (storePlanId === "Free") {
            assert.equal(options.some((option) => option.modelKey === "gpt-6-luna"), true);
          }
        }
      }
    }
  });
}

test("reasoning and effort variants sharing a modelKey are not separate models", () => {
  for (const definition of catalog.aiModelDefinitions) {
    const variants = catalog.aiModelOptions.filter((option) => option.modelKey === definition.key);
    assert.ok(variants.length, `No options for ${definition.key}`);
    assertUniqueModelClasses(variants);
  }
});

test("the same checker rejects Haiku 4.5 and 5.5 when both are visible", () => {
  assert.throws(
    () => assertUniqueModelClasses(
      [{ modelKey: "claude-haiku-4.5" }, ...catalog.aiModelOptions],
      () => true,
      (key) => key === "claude-haiku-4.5" ? { modelClass: "claude-haiku" } : catalog.getAiModelDefinition(key),
    ),
    {
      name: "AssertionError",
      message: "One AI model per class violated: claude-haiku has visible model keys claude-haiku-4.5, claude-haiku-5-5",
    },
  );
});

test("saved picks of older Sol models resolve to the 6.2 model of the same class", () => {
  const saved = {
    "gpt-6.1-sol": "gpt-6.2-sol",
    "gpt-6.1-sol-light": "gpt-6.2-sol-light",
    "gpt-6.1-sol-high": "gpt-6.2-sol-high",
    "gpt-6-sol": "gpt-6.2-sol",
    "gpt-5.6-sol": "gpt-6.2-sol",
  };
  const resolved = Object.entries(saved).map(([id, expected]) => {
    const option = catalog.getAiModelOptionById(id);
    assert.ok(option, id);
    assert.equal(option.id, expected, id);
    assert.equal(catalog.getAiModelDefinition(option.modelKey).modelClass, "gpt-sol", id);
    return option;
  });
  assertUniqueModelClasses(resolved);
});

test("saved picks of older Claude models resolve to the current model of the same class", () => {
  const saved = {
    "claude-haiku-4.5": "claude-haiku",
    "claude-sonnet-5-instant": "claude-sonnet",
    "claude-sonnet-4-5-thinking": "claude-sonnet",
    "claude-opus-5-thinking": "claude-opus",
    "claude-opus-4-8-instant": "claude-opus",
    "claude-opus-5-5-thinking": "claude-opus",
    "claude-sonnet-5-5-instant": "claude-sonnet",
  };
  const resolved = [];
  for (const [id, modelClass] of Object.entries(saved)) {
    const option = catalog.getAiModelOptionById(id, true);
    assert.ok(option, id);
    assert.match(option.modelKey, /^claude-(haiku-5-5|(sonnet|opus)-5-6)$/, id);
    assert.equal(catalog.getAiModelDefinition(option.modelKey).modelClass, modelClass, id);
    resolved.push(option);
  }
  assertUniqueModelClasses(resolved);
  const visible = catalog.aiModelOptions.filter((option) => catalog.isAiModelOptionVisible(option, true));
  assert.equal(visible.some((option) => option.modelKey === "claude-haiku-4.5"), false);
});
