const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const modelKeys = ["glm-5.3", "gemini-3.1-pro-preview"];
let jitiEntryId = 0;

function loadTs(relativePath) {
  const jiti = require("jiti")(
    path.join(root, `tests/jiti-htpr-8207-${++jitiEntryId}.cjs`),
    { interopDefault: true, fsCache: false, alias: { "@": path.join(root, "src") } },
  );
  return jiti(path.join(root, relativePath));
}

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

test("the two new models are catalogued with the gateway ids and their own classes", () => {
  const catalog = loadTs("src/lib/aiModelOptions.ts");
  assert.equal(catalog.getAiModelOptionById("glm-5.3").model, "zai/glm-5.3");
  assert.equal(catalog.getAiModelOptionById("gemini-3.1-pro-preview").model, "google/gemini-3.1-pro-preview");
  assert.equal(catalog.getAiModelDefinition("glm-5.3").modelClass, "glm");
  assert.equal(catalog.getAiModelDefinition("gemini-3.1-pro-preview").modelClass, "gemini-pro");
  assert.equal(catalog.getAiModelDefinition("glm-5.3-flash").modelClass, "glm-flash");
  assert.equal(catalog.getAiModelDefinition("gemini-4-argon").modelClass, "gemini-argon");
});
test("only the two ticket models are recognised as gated", () => {
  const catalog = loadTs("src/lib/aiModelOptions.ts");
  for (const modelKey of modelKeys) assert.equal(catalog.isHtpr8207ModelKey(modelKey), true);
  for (const modelKey of ["glm-5.3-flash", "gemini-4-argon", "gemini-3.8-flash", undefined, null]) {
    assert.equal(catalog.isHtpr8207ModelKey(modelKey), false);
  }
});

test("the model watch fixture lists both new gateway ids so CI sees every picker model offered", () => {
  const fixture = JSON.parse(read("tests/fixtures/model-diff.json"));
  const ids = fixture.gateway.data.map((entry) => entry.id);
  for (const id of ["zai/glm-5.3", "google/gemini-3.1-pro-preview"]) {
    assert.ok(ids.includes(id), id);
  }
});
