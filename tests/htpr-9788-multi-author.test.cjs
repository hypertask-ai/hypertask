const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const load = () => import("../scripts/pstack-verifier.mjs");
const binding = { sha: "a".repeat(40), run: "1", attempt: "1" };
const commit = (message) => ({ author: { login: "hypertask-runners[bot]" }, commit: { message: `Fix\n\n${message}` } });

test("canonical authors retain every body and owned commit family", async () => {
  const { authorFamilies, authorGate } = await load();
  assert.deepEqual(authorFamilies("Author model: openai/gpt-6.1-sol"), ["codex"]);
  const body = "Author model: deepseek/deepseek-v4.1-flash\nAuthor model: ZAI/GLM-5.3-flash\nAuthor model: deepseek/deepseek-v4.1-flash";
  assert.deepEqual(authorFamilies(body, [commit("Author model: openai/gpt-6.1-sol")], "hypertask-runners[bot]"), ["codex", "deepseek", "glm"]);
  for (const invalid of ["", "Author model:", "Author model: unknown", "Author model: openai/unknown", "Author model: deepseek/deepseek-v4.1-flash\nAuthor model: mystery"])
    assert.equal(authorGate(invalid).stop, true);
  assert.equal(authorGate(body, null).stop, true);
  assert.equal(authorGate(body, [commit("Author model: mystery")], "hypertask-runners[bot]").stop, true);
});

test("actual model aliases do not use transport identity", async () => {
  const { authorFamilyOf, modelFamily } = await load();
  for (const model of ["glm-5.3-flash", "zai/glm-5.3-flash", "z-ai/glm-4.7", "zhipuai/glm-4.6v"])
    assert.equal(authorFamilyOf(model), "glm");
  assert.equal(modelFamily("openai/glm-5.3-flash"), "glm");
  assert.equal(modelFamily("zai/deepseek-v4.1-flash"), "deepseek");
  assert.equal(modelFamily("openrouter/unknown"), "other");
});

test("selection excludes all authors and discovers existing credentialed GLM lane", async () => {
  const { pickVerifier, FLASH } = await load();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "htpr-9788-"));
  const keys = ["LADDER_CALL_ROOT", "HTPR_9788_TEST_KEY"];
  const saved = keys.map((key) => process.env[key]);
  try {
    fs.mkdirSync(path.join(dir, "ci"));
    fs.writeFileSync(path.join(dir, "ci", "lanes.json"), JSON.stringify([{ name: "gateway", key_env: keys[1], model: "zai/glm-5.3-flash" }]));
    process.env.LADDER_CALL_ROOT = dir;
    delete process.env.HTPR_9788_TEST_KEY;
    assert.equal(pickVerifier(["codex"], "").model, FLASH);
    assert.match(pickVerifier(["codex", "deepseek"], "openai/gpt-6.1-sol").fail, /no other-family/);
    process.env.HTPR_9788_TEST_KEY = "synthetic-test-credential";
    assert.equal(pickVerifier(["codex", "deepseek"], "").model, "zai/glm-5.3-flash");
    assert.match(pickVerifier(["codex", "deepseek", "glm"], "").fail, /no other-family/);
    assert.match(pickVerifier([], "zai/glm-5.3-flash").fail, /unknown/);
  } finally {
    keys.forEach((key, i) => saved[i] === undefined ? delete process.env[key] : process.env[key] = saved[i]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("plans and verdict bindings retain arrays and reject old scalar metadata", async () => {
  const { planFromRequest, readPlan, readVerdict } = await load();
  const authors = ["codex", "deepseek"];
  const plan = await planFromRequest({ ...binding, authors, files: ["scripts/pstack-verifier.mjs"], title: "HTPR-9788 [INFRA] Multi-author", body: "", diff: "" }, { binding, altModel: "zai/glm-5.3-flash" });
  assert.deepEqual(readPlan(plan, binding).authorFamilies, authors);
  const verdict = { ...binding, verdict: "PASS", authorFamilies: authors, verifierModel: "zai/glm-5.3-flash" };
  assert.deepEqual(readVerdict(JSON.stringify(verdict), binding).authorFamilies, authors);
  assert.equal(readVerdict(JSON.stringify({ ...verdict, sha: "b".repeat(40) }), binding).verdict, "FAIL");
  assert.equal(readVerdict(JSON.stringify({ ...verdict, authorFamilies: "codex" }), binding).verdict, "FAIL");
  assert.throws(() => readPlan({ ...plan, authorFamilies: ["deepseek", "codex"] }, binding), /binding/);
});

test("cache bindings reject added or omitted authors and author-family judges", async () => {
  const { authorBindingMatches, readVerdict } = await load();
  const artifact = { ...binding, verdict: "PASS", authorFamilies: ["codex", "deepseek"], verifierModel: "zai/glm-5.3-flash" };
  assert.equal(authorBindingMatches(artifact, ["codex", "deepseek"]), true);
  assert.equal(authorBindingMatches(artifact, ["codex"]), false);
  assert.equal(authorBindingMatches(artifact, ["codex", "deepseek", "glm"]), false);
  assert.equal(authorBindingMatches({ ...artifact, authorFamilies: "codex" }, ["codex"]), false);
  assert.equal(readVerdict(JSON.stringify({ ...artifact, verifierModel: "openai/gpt-6.1-sol" }), binding).verdict, "FAIL");
});
