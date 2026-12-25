const test = require("node:test");
const assert = require("node:assert/strict");
const { readCatalog } = require("../scripts/model-diff");
const fixture = require("./fixtures/model-diff.json");

const CATALOG = "src/lib/aiModelOptions.ts";
const ALIASES = "src/lib/aiModelAliases.ts";
const load = () => import("../scripts/model-auto-update.mjs");
const offered = (...rows) => ({ gateway: { data: [...structuredClone(fixture.gateway.data), ...rows] } });
const fable = (id, extra = {}) => ({ id: `lab/${id}`, released: 2, ...extra });
const catalog = (model, modelClass = "fable", source = "gateway") => ({
  definitions: [{ key: model, modelClass, label: model, provider: "lab" }],
  options: [{ id: model, modelKey: model, title: model, model: `lab/${model}`, source }],
});

test("a newer version replaces the entry, keeps old picks working and settles after one run", async () => {
  const { planUpdates, applyUpdates, readFiles } = await load();
  const files = readFiles();
  const sources = { gateway: { data: [{ id: "anthropic/claude-opus-5.9" }, { id: "zai/glm-5.9" }] } };
  const updates = planUpdates(readCatalog(files[CATALOG]), sources);
  assert.deepEqual(updates.map((update) => update.modelClass), ["claude-opus", "glm"]);
  const changed = { ...files, ...applyUpdates(files, updates) };
  assert.match(changed[CATALOG], /title: "Opus 5\.9 Thinking",\n    model: "claude-opus-5\.9",\n    directModel: "claude-opus-5-9"/);
  assert.doesNotMatch(changed[CATALOG], /claude-opus-5-6|"glm-5\.4"/);
  for (const old of ["claude-opus-5", "claude-opus-5-5", "claude-opus-5-6"]) {
    assert.ok(changed[ALIASES].includes(`"${old}-thinking": "claude-opus-5-9-thinking"`), old);
  }
  assert.ok(changed[ALIASES].includes('"glm-5.4": "glm-5.9"'));
  assert.ok(changed["src/app/api/ai/chat/stream/modelFallback.ts"].includes('"claude-opus-5.9": "claude-opus-5.6"'));
  const settled = readCatalog(`${changed[CATALOG].replace(/^import .*aiModelDefinitions.*$/m, "")}\n${changed["src/lib/aiModelDefinitions.ts"]}`);
  assert.deepEqual(planUpdates(settled, sources), []);
});

test("only stable, same-shape, affordable versions are picked", async () => {
  const { planUpdates } = await load();
  const pick = (model, rows, modelClass) => planUpdates(catalog(model, modelClass), offered(fable(model, { released: 1 }), ...rows))[0]?.to;
  for (const suffix of ["-preview", "-fast", "-codex", "-image", ":free", ":batch", "-20261224", "-1224"]) {
    assert.equal(pick("fable-5.1", [fable(`fable-5.2${suffix}`)]), undefined, suffix);
  }
  assert.equal(pick("fable-5.1", [fable("fable-5.2"), fable("fable-5.10")]), "lab/fable-5.10");
  assert.equal(pick("fable-5.1", [fable("fable-5.2", { released: 0 })]), undefined);
  assert.equal(pick("fable-5.1", [fable("fable-5.2", { pricing: { input: "0.000006" } })]), undefined);
  assert.equal(pick("fable-5.1-1017", [fable("fable-5.1-0105")]), "lab/fable-5.1-0105");
  assert.equal(pick("fable-k2.5", [fable("fable-k3")], "fable-k2.5-free"), undefined);
});

test("gateway-routed models ignore OpenRouter-only versions, and no catalog at all is an error", async () => {
  const { planUpdates } = await load();
  const openrouter = { data: [{ id: "lab/fable-5.2" }] };
  assert.deepEqual(planUpdates(catalog("fable-5.1"), { openrouter }), []);
  assert.equal(planUpdates(catalog("fable-5.1", "fable", "openai"), { openrouter })[0].to, "lab/fable-5.2");
  assert.throws(() => planUpdates(catalog("fable-5.1"), {}), /No model catalog/);
});
