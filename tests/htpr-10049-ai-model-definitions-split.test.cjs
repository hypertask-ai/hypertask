const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

test("model definitions remain shared through the catalog export and lookup", () => {
  const cache = new Map();
  const aiModelOptions = loadModule("src/lib/aiModelOptions.ts", {}, { cache });
  const aiModelDefinitions = loadModule("src/lib/aiModelDefinitions.ts", {}, { cache });

  assert.equal(aiModelOptions.aiModelDefinitions, aiModelDefinitions.aiModelDefinitions);
  assert.ok(aiModelDefinitions.aiModelDefinitions.length > 0);

  const luna = aiModelDefinitions.aiModelDefinitions.find(({ key }) => key === "gpt-6-luna");
  assert.ok(luna);
  assert.equal(aiModelOptions.getAiModelDefinition("gpt-6-luna"), luna);
});
