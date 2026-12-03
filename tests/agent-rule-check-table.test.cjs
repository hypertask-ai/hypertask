const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { execFileSync } = require("node:child_process");
const test = require("node:test");
const {
  alwaysRules,
  ruleChecks,
  problems,
  codebaseGates,
  gateProblems,
  TABLE_FILE,
} = require("../scripts/lib/agent-rule-check-table.cjs");

const root = resolve(__dirname, "..");
const agentsMarkdown = readFileSync(join(root, "AGENTS.md"), "utf8");
const tableMarkdown = readFileSync(join(root, TABLE_FILE), "utf8");

const table = (...rows) => [
  "| Rule | Enforced by |",
  "| --- | --- |",
  ...rows,
].join("\n");

test("AGENTS.md pairs every Always rule with a check that exists", () => {
  assert.deepEqual(problems(agentsMarkdown, tableMarkdown), []);
});

test("the rule checks file names one row per Always rule", () => {
  const rules = alwaysRules(agentsMarkdown);
  assert.ok(rules.length >= 10, `found ${rules.length} Always rules`);
  assert.equal(ruleChecks(tableMarkdown).length, rules.length);
});

test("a rule row naming a check file that does not exist is reported", () => {
  const rows = table(
    "| Rule one. | `.github/scripts/not-a-real-check.cjs` |",
    "| Rule two. | nothing yet |",
  );
  const rules = ["## Always", "- Rule one.", "- Rule two.", TABLE_FILE].join("\n");
  assert.deepEqual(problems(rules, rows), [
    "Rule row names a check file that does not exist (.github/scripts/not-a-real-check.cjs): Rule one.",
  ]);
});

test("a rule row naming no check at all is reported", () => {
  const rules = ["## Always", "- Rule one.", "- Rule two.", TABLE_FILE].join("\n");
  assert.deepEqual(problems(rules, table("| Rule one. | TBD |", "| Rule two. | nothing yet |")), [
    'Rule row names no check file and does not say "nothing yet": Rule one.',
  ]);
});

test("every Always rule needs its own row and only real rules may have one", () => {
  const rules = ["## Always", "- Rule one.", "- Rule two.", TABLE_FILE].join("\n");
  assert.deepEqual(problems(rules, table("| Rule one. | nothing yet |", "| Gone rule. | nothing yet |")), [
    "Rule has no table row: Rule two.",
    "Table row names no Always rule: Gone rule.",
  ]);
});

test("a missing rule table is reported", () => {
  const rules = ["## Always", "- Rule one."].join("\n");
  assert.deepEqual(problems(rules, ""), [
    "AGENTS.md does not link .claude/reference/rule-checks.md.",
    ".claude/reference/rule-checks.md has no rule table.",
    "Rule has no table row: Rule one.",
  ]);
});

test("the real row shapes pass: a live path and nothing yet", () => {
  const rules = ["## Always", "- Rule one.", "- Rule two.", "", TABLE_FILE].join("\n");
  assert.deepEqual(problems(rules, table(
    "| Rule one. | `.github/scripts/pr-title.cjs` |",
    "| Rule two. | nothing yet |",
  )), []);
});

const gateTable = (gate = "`scripts/gate.mjs`", check = "`plugin/rule`") =>
  `## Codebase and CI gates\n| Constraint | Gate file | Check or ESLint rule |\n| --- | --- | --- |\n| Constraint one | ${gate} | ${check} |`;

test("codebase gates name existing files and registered ESLint rules without dependencies", () => {
  assert.equal(codebaseGates(tableMarkdown).length, 13);
  assert.deepEqual(gateProblems(tableMarkdown), []);
  assert.equal(execFileSync(process.execPath, [join(root, "scripts/check-rule-table.mjs")], {
    cwd: root, encoding: "utf8", timeout: 2000,
  }), "");
});

for (const [before, after, message] of [
  ["eslint-local-rules/legacy-stack-gates.mjs", "eslint-local-rules/missing.mjs", "Missing gate file"],
  ["legacy-stack/no-new-pages-api", "legacy-stack/no-such-rule", "Unknown ESLint rule ID"],
  ["tests/file-size-limit.test.cjs", "tests/missing-check.test.cjs", "Missing check file"],
]) {
  test(`codebase gates reject ${after}`, () => {
    assert.ok(tableMarkdown.includes(before));
    const issues = gateProblems(tableMarkdown.replace(before, after));
    assert.ok(issues.some((issue) => issue.includes(message) && issue.includes(after)), issues.join("\n"));
  });
}

test("Always rows stop before subheadings, including unrelated tables", () => {
  assert.deepEqual(ruleChecks(table("| Rule one. | nothing yet |") + "\n" + gateTable()), [
    { rule: "Rule one.", check: "nothing yet" },
  ]);
});

test("rule discovery includes inline plugins registered by eslint.config.mjs", () => {
  for (const id of [
    "hypertask-tests/no-new-harness", "caller-refusals/boundary",
    "hypertask-flags/no-hand-made-flag-list", "hypertask-flags/no-flag-module-mock",
    "hypertask-soft-delete/no-inline-deleted-read", "hypertask-soft-delete/search-status-scope",
    "hypertask-soft-delete/no-delivery-update-assumed-row",
  ]) {
    assert.deepEqual(gateProblems(gateTable(undefined, `\`${id}\``), { exists: () => true }), []);
  }
});

test("codebase gates require their section, table header and nonempty rows", () => {
  for (const markdown of [
    "", "## Codebase and CI gates",
    gateTable().split("\n").slice(0, -1).join("\n"),
    gateTable().replace("| Constraint |", "| Wrong |"),
    gateTable().replace("| --- | --- | --- |\n", ""),
  ]) {
    assert.ok(gateProblems(markdown).length > 0);
  }
});

test("codebase gates require backticked paths and checks and validate every token", () => {
  const options = { exists: (file) => file === "scripts/gate.mjs", knownRuleIds: new Set(["plugin/rule"]) };
  assert.deepEqual(gateProblems(gateTable(), options), []);
  for (const markdown of [
    gateTable("plain"), gateTable(undefined, "plain"), gateTable(undefined, "`bad token`"),
    gateTable("`scripts/gate.mjs`, `missing.mjs`"),
    gateTable(undefined, "`plugin/rule`, `plugin/missing`"),
    gateTable(undefined, "`plugin/rule`, `tests/missing.cjs`"),
  ]) {
    assert.ok(gateProblems(markdown, options).length > 0);
  }
});
