const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const gate = path.join(root, "scripts/check-no-paid-api-tooling.mjs");
const load = () => import(pathToFileURL(gate).href);
const read = (file) => readFileSync(path.join(root, file), "utf8");

test("the live tooling carries no unauthorised pay-per-use provider call", async () => {
  const { check } = await load();
  assert.deepEqual(check(), []);
});

test("the gate passes the live repository through its command line", async () => {
  assert.equal(execFileSync(process.execPath, ["scripts/check-no-paid-api-tooling.mjs"], {
    cwd: root, encoding: "utf8", timeout: 120000,
  }), "");
});

test("a tooling script that calls a paid provider fails and names plan-pick", async () => {
  const { problems } = await load();
  const seeded = "const key = process.env.OPENAI_API_KEY;\nconst url = 'https://api.openai.com/v1/chat/completions';\n";
  const found = problems(["scripts/new-live-eval.mjs"], () => seeded);
  assert.equal(found.length, 1, found.join("\n"));
  assert.match(found[0], /^scripts\/new-live-eval\.mjs:1 calls a pay-per-use OpenAI key, with no recorded authorisation\. /);
  assert.match(found[0], /subscriptions through `plan-pick --run`/);
  assert.match(found[0], /Valentin's yes/);
});

test("a gateway client import is caught for a new tooling script", async () => {
  const { problems } = await load();
  const found = problems(["scripts/new-gateway.mjs"], () => "import { gateway } from '@ai-sdk/gateway';\n");
  assert.equal(found.length, 1, found.join("\n"));
  assert.match(found[0], /calls the Vercel AI Gateway client/);
});

test("an exempted file that grows a new paid reference fails", async () => {
  const { problems } = await load();
  const grown = `${read("scripts/model-diff")}\nconst extra = 'https://api.anthropic.com/v1/messages';\n`;
  const found = problems(["scripts/model-diff"], () => grown);
  assert.equal(found.length, 1, found.join("\n"));
  assert.match(found[0], /scripts\/model-diff has 6 pay-per-use references, more than the 5 recorded/);
});

test("an exemption with nothing left to exempt fails", async () => {
  const { staleProblems, EXEMPTIONS } = await load();
  const found = staleProblems(new Map());
  assert.equal(found.length, Object.keys(EXEMPTIONS).length, found.join("\n"));
  assert.ok(found.includes("scripts/model-diff is exempt with no pay-per-use reference left; remove the exemption."), found.join("\n"));
});

test("an expiring exemption fails once its date passes", async () => {
  const { staleProblems } = await load();
  const found = staleProblems(new Map([["scripts/ai-eval.cjs", 3]]), "2031-01-01");
  assert.ok(found.includes("scripts/ai-eval.cjs exemption expired on 2027-06-30; get Valentin's yes or move the work onto subscriptions."), found.join("\n"));
});

test("documentation and free model-list discovery keep their recorded exemptions", async () => {
  const { EXEMPTIONS } = await load();
  for (const file of ["scripts/model-diff", ".github/workflows/ai-model-watch.yml", ".claude/reference/architecture.md"]) {
    assert.ok(EXEMPTIONS[file], `${file} records why it may name a provider`);
  }
  assert.ok(!EXEMPTIONS["scripts/check-no-paid-api-tooling.mjs"], "the gate is skipped rather than exempt");
});

test("a tooling script that calls OpenRouter fails and names plan-pick", async () => {
  const { problems } = await load();
  const seeded = "const key = process.env.OPENROUTER_EVAL_KEY;\nconst model = 'typesafe/jev-1.14';\n";
  const found = problems(["scripts/new-openrouter-eval.mjs"], () => seeded);
  assert.equal(found.length, 1, found.join("\n"));
  assert.match(found[0], /^scripts\/new-openrouter-eval\.mjs:1 calls a pay-per-use OpenRouter eval key, with no recorded authorisation\. /);
  assert.match(found[0], /subscriptions through `plan-pick --run`/);
});

test("an OpenRouter endpoint in a new tooling script is caught", async () => {
  const { problems } = await load();
  const seeded = "const url = 'https://openrouter.ai/api/v1/chat/completions';\n";
  const found = problems(["scripts/new-openrouter-call.mjs"], () => seeded);
  assert.equal(found.length, 1, found.join("\n"));
  assert.match(found[0], /calls the pay-per-use OpenRouter endpoint/);
});
