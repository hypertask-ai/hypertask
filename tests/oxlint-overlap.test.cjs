const assert = require("node:assert/strict");
const test = require("node:test");
const { readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { spawnSync } = require("node:child_process");

const root = resolve(__dirname, "..");
const oxlintConfig = JSON.parse(readFileSync(join(root, ".oxlintrc.json"), "utf8"));
const overlap = Object.assign({}, ...[oxlintConfig, ...(oxlintConfig.overrides ?? [])].map((block) => block.rules ?? {}));
const schema = JSON.parse(readFileSync(join(root, "node_modules/oxlint/configuration_schema.json"), "utf8"));
const implemented = new Set(Object.keys(schema.definitions.DummyRuleMap.properties));
const probePath = "tests/oxlint-overlap-probe.tsx";
const staysInEslint = /^(?:local|hypertask-ui|hypertask-style|hypertask-tests|tailwindcss|@next|react-hooks|@typescript-eslint)\//;

test("every rule handed to Oxlint exists and no Hypertask rule is handed over", () => {
  const ids = Object.keys(overlap);
  assert.ok(ids.length > 0);
  for (const id of ids) {
    assert.doesNotMatch(id, staysInEslint, `${id} belongs to ESLint`);
    assert.ok(implemented.has(id), `Oxlint does not implement ${id}`);
    const severity = Array.isArray(overlap[id]) ? overlap[id][0] : overlap[id];
    assert.match(String(severity), /^(?:error|warn)$/, `${id} needs a severity`);
  }
});

test("core correctness rules are enabled repository-wide without taking redeclaration checks", () => {
  const expected = [
    "for-direction",
    "no-compare-neg-zero",
    "no-const-assign",
    "no-debugger",
    "no-dupe-class-members",
    "no-dupe-else-if",
    "no-dupe-keys",
    "no-duplicate-case",
    "no-loss-of-precision",
    "no-self-assign",
    "no-setter-return",
    "no-sparse-arrays",
    "no-unsafe-finally",
    "no-unsafe-negation",
    "use-isnan",
    "valid-typeof",
    "no-async-promise-executor",
    "no-ex-assign",
    "no-import-assign",
    "no-obj-calls",
    "no-this-before-super",
    "no-unreachable",
  ];
  const core = Object.fromEntries(Object.entries(oxlintConfig.rules).filter(([id]) => !id.includes("/")));
  assert.deepEqual(core, Object.fromEntries(expected.map((id) => [id, "error"])));
  for (const id of expected) assert.ok(implemented.has(id), `Oxlint does not implement ${id}`);
  assert.equal(overlap["no-redeclare"], undefined);
  assert.equal(overlap["typescript/no-redeclare"], undefined);
});

test("ESLint turns off exactly the rules Oxlint owns", async () => {
  const { default: config } = await import("../eslint.config.mjs");
  const namespaces = { nextjs: "@next/next", typescript: "@typescript-eslint" };
  const expected = Object.fromEntries(Object.keys(overlap).map((id) => {
    const [namespace, name] = id.split("/");
    return [namespaces[namespace] ? `${namespaces[namespace]}/${name}` : id, "off"];
  }));
  const handoff = config.find((block) => block.rules?.["react/no-children-prop"] === "off");
  assert.deepEqual(handoff.rules, expected);
  const { ESLint } = require("eslint");
  const eslint = new ESLint({ cwd: root });
  for (const file of [probePath, "src/lib/oxlint-overlap-probe.tsx", "scripts/oxlint-overlap-probe.cjs"]) {
    const effective = await eslint.calculateConfigForFile(file);
    for (const id of Object.keys(expected)) {
      assert.equal(effective.rules[id]?.[0], 0, `ESLint still runs ${id} in ${file}`);
    }
    const redeclare = file.endsWith(".cjs") ? "no-redeclare" : "@typescript-eslint/no-redeclare";
    assert.equal(effective.rules[redeclare][0], 2);
    if (!file.endsWith(".cjs")) {
      assert.equal(effective.rules["import/no-duplicates"][0], 2);
      assert.equal(effective.rules["@next/next/no-location-assign-relative-destination"][0], 1);
    }
  }
});

test("supported Next rules retain the preset severity without re-enabling disabled rules", async () => {
  const { default: nextConfigs } = await import("eslint-config-next/core-web-vitals");
  const preset = Object.assign({}, ...nextConfigs.map((block) => block.rules ?? {}));
  const staysDisabled = ["@next/next/no-html-link-for-pages", "@next/next/no-img-element"];
  const expected = Object.fromEntries(Object.entries(preset)
    .filter(([id]) => id.startsWith("@next/next/") && !staysDisabled.includes(id))
    .map(([id, value]) => [id.replace("@next/next/", "nextjs/"), value])
    .filter(([id]) => implemented.has(id)));
  const nextRules = Object.fromEntries(Object.entries(oxlintConfig.rules).filter(([id]) => id.startsWith("nextjs/")));
  assert.deepEqual(nextRules, expected);
  for (const id of ["react/display-name", "react/jsx-key", "jsx-a11y/alt-text", "nextjs/no-html-link-for-pages"]) {
    assert.equal(overlap[id], undefined, `${id} must stay owned by ESLint`);
    assert.notEqual(preset[id.replace("nextjs/", "@next/next/")], "off", `${id} must stay enabled for ESLint`);
  }
  for (const id of ["react/no-unknown-property", "react/jsx-no-target-blank", "nextjs/no-img-element"]) {
    assert.equal(overlap[id], undefined, `${id} must stay disabled`);
  }
});

test("TypeScript suppression comments are forbidden only in the four clean core directories", () => {
  const owners = oxlintConfig.overrides.filter((block) => block.rules?.["typescript/ban-ts-comment"]);
  assert.equal(oxlintConfig.rules["typescript/ban-ts-comment"], undefined);
  assert.equal(owners.length, 1);
  assert.deepEqual(owners[0].files, [
    "src/lib/**/*.{ts,tsx}",
    "src/utils/**/*.{ts,tsx}",
    "src/hooks/**/*.{ts,tsx}",
    "src/pages/**/*.{ts,tsx}",
  ]);
  assert.deepEqual(owners[0].rules["typescript/ban-ts-comment"], ["error", {
    "ts-ignore": true,
    "ts-expect-error": true,
    "ts-nocheck": true,
  }]);
});

test("the probe file stays outside the TypeScript program", () => {
  const tsconfig = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8"));
  assert.ok(tsconfig.include.includes("**/*.tsx"), "tsc globs tsx files");
  assert.ok(
    (tsconfig.exclude ?? []).includes(probePath),
    `${probePath} exists only while this suite runs, so tsc must not glob it`,
  );
});

test("Oxlint reports a handed-over rule in the repository", () => {
  const probe = join(root, probePath);
  writeFileSync(probe, 'export function Probe() {\n  return <div children="text" />;\n}\n');
  try {
    const result = spawnSync(join(root, "node_modules/.bin/oxlint"), [probePath], {
      cwd: root,
      encoding: "utf8",
    });
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    assert.notEqual(result.status, 0, output);
    assert.match(output, /no-children-prop/, output);
    console.log("oxlint probe: caught react/no-children-prop");
  } finally {
    rmSync(probe, { force: true });
  }
});
