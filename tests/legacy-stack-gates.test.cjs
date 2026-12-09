const assert = require("node:assert/strict");
const test = require("node:test");
const { existsSync, readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { Linter } = require("eslint");
const parser = require("@typescript-eslint/parser");
const baseline = require("../eslint-local-rules/legacy-stack-baseline.json");
const pluginPromise = import("../eslint-local-rules/legacy-stack-gates.mjs");
const route = "src/app/api/tours/update/route.ts";

async function lint(code, filename = route) {
  const { legacyStackGatesLintConfig } = await pluginPromise;
  return new Linter().verify(code, [{
    files: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"],
    languageOptions: { parser, parserOptions: { ecmaFeatures: { jsx: true } } },
  }, legacyStackGatesLintConfig], { filename: path.resolve(__dirname, "..", filename) });
}

function rejects(messages, rule, count = 1) {
  assert.equal(messages.length, count, JSON.stringify(messages));
  assert.ok(messages.every(message => message.ruleId === `legacy-stack/${rule}`));
}

test("new Pages API files name the App Router replacement; baseline files pass", async () => {
  const messages = await lint("export default function handler() {}", "src/pages/api/new-endpoint.ts");
  rejects(messages, "no-new-pages-api");
  assert.match(messages[0].message, /src\/app\/api\/<route>\/route\.ts/);
  assert.deepEqual(await lint("export default function handler() {}", baseline.pagesApi[0]), []);
});

test("all dependency import forms and subpaths fail only outside the baseline", async () => {
  for (const [dependency, replacement] of [["axios", /native fetch or @\/lib\/api\/typedClient/], ["nookies", /cookies\(\) from next\/headers/]]) {
    for (const source of [dependency, `${dependency}/lib/legacy`]) {
      for (const code of [
        `import client from "${source}";`,
        `export { default as client } from "${source}";`,
        `export * from "${source}";`,
        `import("${source}");`,
        `require("${source}");`,
        `import(\`${source}\`);`,
        `require(\`${source}\`);`,
      ]) {
        const messages = await lint(code, "src/lib/new-client.ts");
        rejects(messages, `no-new-${dependency}-imports`);
        assert.match(messages[0].message, replacement);
        if (baseline[dependency].length > 0) assert.deepEqual(await lint(code, baseline[dependency][0]), []);
      }
    }
    assert.deepEqual(await lint(`import client from "${dependency}-other";`, "src/lib/new-client.ts"), []);
  }
});

test("API console formats must be constant strings", async () => {
  assert.equal(baseline.taintedConsole[route] ?? 0, 0);
  for (const code of [
    'console.log(`Tour updated for ${tourId}`);',
    'console.error("Failed: " + userInput);',
    'console.warn(errMessage);',
    'console.info(error.message);',
    'console.debug(getMessage());',
    'console["log"](input);',
    'console?.error(input);',
    'console.log(123);',
    'console.log({ message: input });',
  ]) {
    const messages = await lint(code);
    rejects(messages, "no-tainted-console-format");
    assert.match(messages[0].message, /constant string.*structured object second argument.*js\/tainted-format-string/);
    assert.deepEqual(await lint(code, "src/lib/logger.ts"), []);
  }
  for (const code of [
    'console.log("Tour updated", { tourId });',
    'console.log(`Static message`);',
    'console.log(""); console.warn();',
    'logger.log(input); console.trace(input);',
    'function run(console: Console) { console.error(input); }',
    'const console = logger; console.log(input);',
    'import console from "custom-console"; console.log(input);',
  ]) assert.deepEqual(await lint(code), []);
  rejects(await lint('function run() { console.error(input); }'), "no-tainted-console-format");
});

test("existing API allowances report only excess calls in source order", async () => {
  const [file, allowance] = Object.entries(baseline.taintedConsole).find(([name]) => name.startsWith("src/app/api/"));
  const allowed = "console.log(input);\n".repeat(allowance);
  assert.deepEqual(await lint(allowed, file), []);
  const messages = await lint(`${allowed}console.warn(input); console.error(input);`, file);
  rejects(messages, "no-tainted-console-format", 2);
  assert.deepEqual(messages.map(message => message.column), [1, 22]);
  assert.match(messages[0].message, /console\.warn/);
  assert.match(messages[1].message, /console\.error/);
});

test("Pages API keeps no tainted console allowance", async () => {
  assert.deepEqual(
    Object.keys(baseline.taintedConsole).filter(name => name.startsWith("src/pages/api/")),
    [],
    "every src/pages/api/ tainted console is cleaned, so the baseline allows none",
  );
  const messages = (await lint("console.log(input);", "src/pages/api/example.ts"))
    .filter(message => message.ruleId === "legacy-stack/no-tainted-console-format");
  rejects(messages, "no-tainted-console-format");
});

test("lib, pages, and hooks keep no axios allowance", () => {
  assert.deepEqual(
    baseline.axios.filter(file => /^src\/(lib|pages|hooks)\//.test(file)),
    [],
    "every src/lib/, src/pages/, and src/hooks/ axios import is replaced by native fetch, so the baseline allows none",
  );
});

test("baselines are sorted, unique, and contain only existing paths", () => {
  assert.deepEqual(baseline.nookies, [], "the nookies baseline stays empty, so every nookies import fails");
  for (const files of [baseline.pagesApi, baseline.axios, Object.keys(baseline.taintedConsole)]) assert.ok(files.length > 0);
  for (const files of [baseline.pagesApi, baseline.axios, baseline.nookies, Object.keys(baseline.taintedConsole)]) {
    assert.deepEqual(files, [...new Set(files)].sort());
    for (const file of files) {
      assert.match(file, /^src\//);
      assert.ok(existsSync(path.resolve(__dirname, "..", file)), file);
    }
  }
  for (const count of Object.values(baseline.taintedConsole)) assert.ok(Number.isInteger(count) && count > 0);
});

test("cache version hashes both rule and baseline; no gate overlaps Oxlint", async () => {
  const { legacyStackGatesPlugin, legacyStackGatesLintConfig } = await pluginPromise;
  const hash = createHash("sha256");
  for (const file of ["legacy-stack-gates.mjs", "legacy-stack-baseline.json"]) hash.update(readFileSync(path.join(__dirname, "../eslint-local-rules", file)));
  assert.equal(legacyStackGatesPlugin.meta.version, hash.digest("hex"));
  const oxlint = require("../.oxlintrc.json");
  const owned = new Set([oxlint, ...(oxlint.overrides ?? [])].flatMap(block => Object.keys(block.rules ?? {})));
  for (const id of Object.keys(legacyStackGatesLintConfig.rules)) assert.ok(!owned.has(id), id);
  assert.deepEqual(await lint('console.log(input);', "src/app/api/new/route.generated.ts"), []);
});
