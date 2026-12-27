const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const { resolve } = require("node:path");
const { Linter, ESLint } = require("eslint");
const parser = require("@typescript-eslint/parser");

const root = resolve(__dirname, "..");
const rulePromise = import("../eslint-local-rules/ai-funding-provider-clients.mjs");

async function lint(code, filename = "src/app/api/ai/_lib/someCaller.ts") {
  const { aiFundingProviderClientsLintConfig } = await rulePromise;
  return new Linter({ cwd: root }).verify(
    code,
    [
      {
        files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"],
        languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      },
      aiFundingProviderClientsLintConfig,
    ],
    { filename: resolve(root, filename), allowInlineConfig: false },
  );
}

test("rejects importing or calling provider client factories outside aiFunding.ts and names aiFunding.ts", async () => {
  const cases = [
    ['import { createGateway } from "ai";\nconst g = createGateway({ apiKey: "vck_x" });', "createGateway"],
    ['import { createAnthropic } from "@ai-sdk/anthropic";\nconst a = createAnthropic({ apiKey: "sk-x" });', "createAnthropic"],
    ['import { createOpenAI } from "@ai-sdk/openai";\nconst o = createOpenAI({ apiKey: "sk-x" });', "createOpenAI"],
    ['import { createOpenRouter } from "@openrouter/ai-sdk-provider";\nconst r = createOpenRouter({ apiKey: "sk-x" });', "createOpenRouter"],
    ['const g = ai.createGateway({ apiKey: "vck_x" });', "createGateway"],
  ];

  for (const [code, factory] of cases) {
    const messages = await lint(code, "src/lib/ai/rogueCaller.ts");
    assert.ok(messages.length >= 1, `expected violation for ${factory}`);
    for (const message of messages) {
      assert.equal(message.ruleId, "ai-funding/no-direct-provider-clients");
      assert.match(message.message, /src\/app\/api\/ai\/_lib\/aiFunding\.ts/);
      assert.ok(message.message.includes(factory), message.message);
    }
  }
});

test("allows all four provider client factories inside src/app/api/ai/_lib/aiFunding.ts", async () => {
  const code = [
    'import { createGateway } from "ai";',
    'import { createAnthropic } from "@ai-sdk/anthropic";',
    'import { createOpenAI } from "@ai-sdk/openai";',
    'import { createOpenRouter } from "@openrouter/ai-sdk-provider";',
    'export const a = createGateway({ apiKey: "vck_x" });',
    'export const b = createAnthropic({ apiKey: "sk-x" });',
    'export const c = createOpenAI({ apiKey: "sk-x" });',
    'export const d = createOpenRouter({ apiKey: "sk-x" });',
  ].join("\n");
  const messages = await lint(code, "src/app/api/ai/_lib/aiFunding.ts");
  assert.deepEqual(messages, []);
});

test("real ESLint config enforces the rule on src/ files and passes on the real codebase files", async () => {
  const eslint = new ESLint({ cwd: root });
  const callerConfig = await eslint.calculateConfigForFile("src/app/api/ai/_lib/modelProvider.ts");
  assert.equal(callerConfig.rules["ai-funding/no-direct-provider-clients"][0], 2);

  const results = await eslint.lintFiles([
    "src/app/api/ai/_lib/aiFunding.ts",
    "src/app/api/ai/_lib/modelProvider.ts",
    "src/app/api/ai/_lib/editorAi.ts",
    "src/lib/ai/batch/gatewayBatch.ts",
    "src/lib/demo/generateDemoBoard.ts",
    "src/app/api/demo/chat/stream/route.ts",
  ]);
  for (const result of results) {
    const directClientErrors = result.messages.filter(
      (message) => message.ruleId === "ai-funding/no-direct-provider-clients",
    );
    assert.deepEqual(directClientErrors, [], result.filePath);
  }
});

const baseline = require("../eslint-local-rules/ai-funding-provider-clients-baseline.json");
const ruleId = "ai-funding/no-direct-provider-clients";
const rawAccess = {
  "raw OpenRouter fetch": ['await fetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST" });', "openrouter.ai"],
  "OpenRouter URL held in a constant": ['const url = "https://openrouter.ai/api/alpha/decisions";\nawait fetch(url);', "openrouter.ai"],
  "Anthropic URL in a template": ["await fetch(`https://api.anthropic.com/v1/${path}`);", "api.anthropic.com"],
  "OpenAI host": ['await fetch("https://api.openai.com/v1/embeddings");', "api.openai.com"],
  "Vercel AI Gateway host": ['await fetch("https://ai-gateway.vercel.sh/v1/models");', "ai-gateway.vercel.sh"],
  "OpenRouter key read": ["const key = process.env.OPENROUTER_API_KEY?.trim();", "OPENROUTER_API_KEY"],
  "bracket key read": ['const key = process.env["OPENROUTER_API_KEY"];', "OPENROUTER_API_KEY"],
  "destructured key read": ["const { OPENROUTER_API_KEY: key } = process.env;", "OPENROUTER_API_KEY"],
  "key name held in a constant": ['const name = "ANTHROPIC_API_KEY";\nconst key = process.env[name];', "ANTHROPIC_API_KEY"],
  "OpenAI key read": ["const key = process.env.OPENAI_API_KEY;", "OPENAI_API_KEY"],
};

for (const [name, [code, target]] of Object.entries(rawAccess)) {
  test(`rejects ${name} outside aiFunding.ts and allows it inside`, async () => {
    const messages = await lint(code, "src/lib/ai/rogueCaller.ts");
    assert.deepEqual(messages.map((message) => message.ruleId), [ruleId]);
    assert.ok(messages[0].message.includes(target), messages[0].message);
    assert.match(messages[0].message, /src\/app\/api\/ai\/_lib\/aiFunding\.ts/);
    assert.deepEqual(await lint(code, "src/app/api/ai/_lib/aiFunding.ts"), []);
  });
}

test("allows links to provider key pages and unrelated environment keys", async () => {
  const code = [
    'const link = "https://openrouter.ai/keys";',
    'const docs = "https://console.anthropic.com/settings/keys";',
    "const key = process.env.TURBOPUFFER_EMBEDDINGS_API_KEY;",
  ].join("\n");
  assert.deepEqual(await lint(code, "src/lib/ai/rogueCaller.ts"), []);
});

for (const [file, allowed] of Object.entries(baseline)) {
  test(`${file} uses exactly its baseline allowance and cannot grow`, async () => {
    const source = readFileSync(resolve(root, file), "utf8");
    assert.equal((await lint(source, "src/lib/ai/rogueCaller.ts")).length, allowed);
    assert.deepEqual(await lint(source, file), []);
    const grown = await lint(`${source}\nfetch("https://openrouter.ai/api/v1/models");\n`, file);
    assert.deepEqual(grown.map((message) => message.ruleId), [ruleId]);
  });
}

test("a baseline allowance never excuses a provider client factory", async () => {
  const [file] = Object.keys(baseline);
  const messages = await lint('const client = ai.createGateway({ apiKey: "vck_x" });', file);
  assert.deepEqual(messages.map((message) => message.ruleId), [ruleId]);
});
