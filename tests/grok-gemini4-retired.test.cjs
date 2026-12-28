const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const modelKeys = ["grok-4.7", "gemini-4-argon"];
let jitiEntryId = 0;

function loadTs(relativePath) {
  const jiti = require("jiti")(
    path.join(root, `tests/jiti-grok-gemini4-${++jitiEntryId}.cjs`),
    { interopDefault: true, fsCache: false, alias: { "@": path.join(root, "src") } },
  );
  return jiti(path.join(root, relativePath));
}

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

test("default picker visibility hides both models and keeps every other one", () => {
  const catalog = loadTs("src/lib/aiModelOptions.ts");
  for (const haiku55Enabled of [false, true]) {
    const hidden = catalog.aiModelOptions.filter((option) => !catalog.isAiModelOptionVisible(option, haiku55Enabled, true));
    assert.deepEqual([...new Set(hidden.map((option) => option.modelKey))].sort(), [...modelKeys].sort());
  }
});

test("web pickers never list either model", () => {
  for (const file of [
    "src/components/Global/modelSelectorHelpers.ts",
    "src/components/Modals/Settings/AiFeaturesSection.tsx",
    "src/app/agents/[agentId]/AgentConfigForm.tsx",
  ]) {
    assert.ok(read(file).includes("= aiModelOptions.filter((option) => !isGrokGemini4ModelKey(option.modelKey));"), file);
  }
});

test("only the two retired models are recognised", () => {
  const catalog = loadTs("src/lib/aiModelOptions.ts");
  for (const modelKey of modelKeys) assert.equal(catalog.isGrokGemini4ModelKey(modelKey), true);
  for (const modelKey of ["gemini-3.8-flash", "gpt-6-luna", "deepseek-v4.1-flash", undefined, null]) {
    assert.equal(catalog.isGrokGemini4ModelKey(modelKey), false);
  }
});

test("server model selection replaces a saved or requested retired model with the plan default", () => {
  for (const file of ["src/lib/ai/chatStream/turnModel.ts", "src/app/api/ai/_lib/editorAi.ts"]) {
    assert.match(
      read(file),
      /if \(isGrokGemini4ModelKey\(selection\.modelOption\?\.modelKey\)\) \{\s*selection = selectionFromModelOption\(\s*filterModelOptionForTeam\(requestDefaultModelOption,/,
      file,
    );
  }
  const features = read("src/utils/controllers/teams/aiFeatureModelsLogic.ts");
  for (const key of ["savedModelKey", "selectedModelKey", "resolved.modelKey"]) {
    assert.ok(features.includes(`isGrokGemini4ModelKey(${key})`), key);
  }
});
