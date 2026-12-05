const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { stubFlags } = require("./helpers/flags.cjs");
const { definitions } = require("./helpers/flag-files.cjs");

const rules = import("../eslint-local-rules/flag-stubs.mjs");
const root = resolve(__dirname, "..");
const message = "use stubFlags({<key>: ...}) from tests/helpers/flags; a retired key then fails loudly";
const file = "tests/example.test.cjs";
const unkeyed = "const flags = { isFeatureEnabled: async () => enabled };\n";

for (const [sha, name, lines] of [
  ["a28538edc9", "htpr-8099-smart-label-refusal.test.cjs", [53]],
  ["a28538edc9", "htpr-7061-remind-without-inbox.test.cjs", [74]],
  ["9f6bb1dd20", "htpr-8200-blocker-list.test.cjs", [35, 67]],
]) {
  test(`${sha}: the real broken ${name} fails with the keyed-helper fix`, async () => {
    const { newUnkeyedFlagStubFindings } = await rules;
    const source = readFileSync(join(__dirname, "fixtures/htpr-10106", `${sha}-${name.replace(".test.cjs", ".cjs")}.txt`), "utf8");
    const findings = newUnkeyedFlagStubFindings(null, source, `tests/${name}`);
    assert.deepEqual(findings.map((finding) => [finding.line, finding.message]), lines.map((line) => [line, message]));
    assert.deepEqual(newUnkeyedFlagStubFindings(source, `const unrelated = 1;\n${source}`, `tests/${name}`), []);
  });
}

test("keyed stubs return explicit booleans and reject missing registered values", async () => {
  const [first, second] = definitions().map(({ key }) => key);
  assert.ok(first && second);
  const flags = stubFlags({ [first]: false, [second]: true });
  assert.equal(await flags.isFeatureEnabled(first, 985), false);
  assert.equal(await flags.isFeatureEnabled(second, 985), true);
  await assert.rejects(stubFlags({}).isFeatureEnabled(first), (error) =>
    error.message.includes(`${first} has no stub value`) && error.message.includes(`stubFlags({ "${first}": ... })`));
});

test("keyed callbacks receive the key and caller arguments and can reject", async () => {
  const [{ key }] = definitions();
  const calls = [];
  const flags = stubFlags({ [key]: async (...args) => { calls.push(args); return false; } });
  assert.equal(await flags.isFeatureEnabled(key, 985, "team"), false);
  assert.deepEqual(calls, [[key, 985, "team"]]);
  const failure = new Error("Flag store unavailable");
  await assert.rejects(stubFlags({ [key]: () => { throw failure; } }).isFeatureEnabled(key), (error) => error === failure);
});

test("real retired keys fail at setup and lookup instead of passing a stale test", async () => {
  for (const key of ["htpr-8099-smart-label-refusal", "htpr-7061-remind-without-inbox", "htpr-8200-blocker-list"]) {
    const namesFix = (error) => error.message.includes(key) && error.message.includes("Remove the retired key") && error.message.includes("src/lib/flags/definitions");
    assert.throws(() => stubFlags({ [key]: true }), namesFix);
    await assert.rejects(stubFlags({}).isFeatureEnabled(key), namesFix);
  }
});

test("new literals fail, including multiline and quoted properties in JS and TS tests", async () => {
  const { newUnkeyedFlagStubFindings } = await rules;
  for (const extension of ["cjs", "mjs", "ts", "tsx"]) {
    for (const source of [
      unkeyed,
      'const flags = { ["isFeatureEnabled"]: async () => { return false; } };',
      "const flags = {\n async isFeatureEnabled() {\n return true;\n }\n};",
    ]) {
      const findings = newUnkeyedFlagStubFindings(null, source, `tests/example.test.${extension}`);
      assert.equal(findings.length, 1, source);
      assert.equal(findings[0].message, message);
    }
  }
});

test("only added stubs fail; unchanged debt, formatting, strings and keyed stubs pass", async () => {
  const { newUnkeyedFlagStubFindings: findings } = await rules;
  assert.deepEqual(findings(unkeyed, `const unrelated = 1;\n${unkeyed}`, file), []);
  assert.deepEqual(findings(unkeyed, unkeyed.replace("async () => enabled", "async ( ) =>\n enabled"), file), []);
  assert.equal(findings(unkeyed, `${unkeyed}\n${unkeyed.replace("const flags", "const moreFlags")}`, file).length, 1);
  assert.equal(findings(unkeyed, unkeyed.replace("=> enabled", "=> true"), file).length, 1);
  assert.deepEqual(findings(unkeyed, 'const flags = stubFlags({ "registered-key": true });', file), []);
  assert.deepEqual(findings(null, 'const example = "isFeatureEnabled: async () => true";', file), []);
  assert.equal(findings(unkeyed, "const broken = (", file)[0].fatal, true);
});

test("the CLI checks exact heads against the merge base and allows renamed existing debt", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "htpr-10106-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  function git(...args) {
    const result = spawnSync("git", args, { cwd: directory, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  function commit() {
    git("add", ".");
    git("commit", "-qm", "flag stub fixture");
    return git("rev-parse", "HEAD");
  }
  const check = (base, head) => spawnSync(process.execPath, [join(root, "scripts/check-flag-stubs.mjs"), base, head], { cwd: directory, encoding: "utf8" });
  git("init", "-q", "-b", "production");
  git("config", "user.name", "Flag stub fixture");
  git("config", "user.email", "flag-stub-fixture@users.noreply.github.com");
  git("config", "core.hooksPath", "/dev/null");
  mkdirSync(join(directory, "tests"));
  writeFileSync(join(directory, "tests/old.test.cjs"), unkeyed);
  const fork = commit();
  git("switch", "-qc", "candidate");
  git("mv", "tests/old.test.cjs", "tests/renamed.test.cjs");
  assert.equal(check(fork, commit()).status, 0);
  const added = unkeyed.replace("=> enabled", "=> true");
  writeFileSync(join(directory, "tests/new.test.cjs"), added);
  const head = commit();
  git("switch", "-qc", "advanced-base", fork);
  writeFileSync(join(directory, "tests/new.test.cjs"), added);
  const advancedBase = commit();
  writeFileSync(join(directory, "tests/new.test.cjs"), "const flags = stubFlags({});\n");
  const failing = check(advancedBase, head);
  assert.equal(failing.status, 1);
  assert.ok(failing.stderr.includes(`tests/new.test.cjs:1: ${message}`), failing.stderr);
});

test("CI wires the new-stub check into ci-checks with the exact PR commits", () => {
  const yaml = require("js-yaml");
  const workflow = yaml.load(readFileSync(join(root, ".github/workflows/ci-tests.yml"), "utf8"));
  const launcher = workflow.jobs["ci-checks"].steps.find((step) => step.name === "Run independent static checks");
  assert.ok(launcher.run.includes('node scripts/check-flag-stubs.mjs "$BASE_SHA" "$HEAD_SHA"'));
  assert.ok(launcher.run.includes("run_lane flag-stubs"));
  assert.equal(launcher.env.BASE_SHA, "${{ github.event.pull_request.base.sha }}");
  assert.equal(launcher.env.HEAD_SHA, "${{ github.event.pull_request.head.sha }}");
});
