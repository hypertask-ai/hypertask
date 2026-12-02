const assert = require("node:assert/strict");
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const yaml = require("js-yaml");

const ROOT = path.join(__dirname, "..");
const load = () => import("../scripts/pstack-verifier.mjs");
const binding = { sha: "a".repeat(40), run: "9", attempt: "1" };
const plan = (files, extra = {}) => ({ ...binding, actions: [], expect: [], authorFamilies: ["claude"], verifierModel: "deepseek/deepseek-v4.1-flash", reason: "no user path", files, filesTruncated: false, ...extra });
const request = (title, files) => ({
  ...binding, authors: ["claude"], title, body: "Author-Model: claude", diff: "",
  files, filesTruncated: false, baseSha: "b".repeat(40), boardPath: "/project?id={id}", taskPath: "/detail/project-{id}/1",
});
const green = (verifier) => ({
  runs: verifier.REQUIRED_CI_CONTEXTS.map((name) => ({ name, conclusion: "success" })),
  statuses: verifier.REQUIRED_CI_CONTEXTS.map((context) => ({ context, state: "success" })),
});
const read = (file) => readFileSync(path.join(ROOT, file), "utf8");

function tracedBuildInputs() {
  const pkg = JSON.parse(read("package.json"));
  const vercel = JSON.parse(read("vercel.json"));
  const seeds = new Set();
  const expand = (command, seen = new Set()) => {
    for (const match of String(command ?? "").matchAll(/(?:^|[\s"'(])\.?\/?((?:scripts|\.github\/scripts)\/[\w./-]+\.(?:mjs|cjs|js))/g)) seeds.add(match[1]);
    for (const match of String(command ?? "").matchAll(/npm run ([\w:-]+)/g)) {
      if (!seen.has(match[1])) { seen.add(match[1]); expand(pkg.scripts[match[1]], seen); }
    }
  };
  for (const key of ["build", "prebuild", "postinstall", "vercel-build"]) expand(pkg.scripts[key]);
  for (const key of ["ignoreCommand", "buildCommand", "installCommand"]) expand(vercel[key]);
  expand(read("next.config.js"));
  const traced = new Set();
  const visit = (file) => {
    if (traced.has(file) || !existsSync(path.join(ROOT, file))) return;
    traced.add(file);
    for (const match of read(file).matchAll(/(?:from\s*|import\s*\(\s*|require(?:\.resolve)?\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g)) {
      visit(path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1])));
    }
  };
  for (const seed of seeds) visit(seed);
  return [...traced].sort();
}

test("every script the production build runs is a build input, so it is never skipped as no user path", async () => {
  const { BUILD_INPUTS, hasAppPath, hasAppCode, selectPlan, harnessOnlyBugfix, docsShortcut } = await load();
  const traced = tracedBuildInputs();
  assert.ok(traced.includes("scripts/generate-flag-index.mjs"));
  assert.ok(traced.includes(".github/scripts/feature-flag-registry.mjs"));
  assert.ok(traced.includes("scripts/run-production-migrations.mjs"));
  assert.deepEqual(traced, [...BUILD_INPUTS].sort());
  for (const file of BUILD_INPUTS) {
    assert.equal(hasAppPath([file]), true, file);
    assert.equal(hasAppCode([file]), true, file);
    assert.equal(selectPlan([file], false), null, file);
    assert.equal(docsShortcut([file], false), false, file);
    assert.equal(harnessOnlyBugfix("HTPR-1 [BUGFIX] flag index", [file]), false, file);
  }
});

const VISIBLE = [
  ["a page", ["src/app/project/page.tsx"]],
  ["a component", ["src/components/board/TaskCard.tsx"]],
  ["a client hook", ["src/hooks/useBoard.ts"]],
  ["an API route", ["src/pages/api/tasks/single.ts"]],
  ["a public asset", ["public/login-app-dark.png"]],
  ["the token sheet", ["tokens.css"]],
  ["the next config", ["next.config.js"]],
  ["the flag index generator", ["scripts/generate-flag-index.mjs"]],
  ["the flag registry the build imports", [".github/scripts/feature-flag-registry.mjs"]],
  ["the deploy migrations", ["scripts/run-production-migrations.mjs"]],
  ["a page with its test and docs", ["src/app/inbox/page.tsx", "tests/inbox.test.cjs", "docs/inbox.md"]],
];

for (const [name, files] of VISIBLE) {
  test(`${name} is never passed as no user path`, async () => {
    const { decide, planFromRequest } = await load();
    const planned = await planFromRequest(request("HTPR-1 [IMPROVE] change", files), {
      binding, altModel: "google/gemini-3.8-flash", pages: [], readSource: () => "",
      ask: () => ({ actions: [], expect: [], reason: "no user path: nothing changes on screen" }),
    });
    assert.notEqual(planned.reason, "no user path: non-app files only");
    assert.notEqual(planned.reason, "no user path: no app code changed");
    const empty = plan(files, { reason: "no user path: nothing changes on screen" });
    for (const gate of [{ checksPassed: true }, { checksPassed: false, checksPending: true }, { checksPassed: true, checksPending: true }]) {
      const verdict = decide({ model: {}, plan: empty, evidence: null, binding, ...gate });
      assert.ok(["FAIL", "UNEVALUATED"].includes(verdict.verdict), `${JSON.stringify(gate)} gave ${verdict.verdict}`);
    }
    const reachable = decide({ model: {}, plan: { ...empty, reachable: ["src/app/project/page.tsx"] }, evidence: null, binding, checksPassed: false, checksPending: true });
    assert.equal(reachable.verdict, "UNEVALUATED");
  });
}

test("an app change with an empty plan and slow checks fails instead of waiting for a green PASS", async () => {
  const { decide } = await load();
  const empty = plan(["src/app/project/page.tsx"]);
  const waiting = decide({ model: {}, plan: empty, evidence: null, binding, checksPassed: false, checksPending: true });
  assert.equal(waiting.verdict, "FAIL");
  assert.match(waiting.notes, /^no user path verified/);
});

for (const [name, files] of [
  ["docs and skills", ["docs/ci.md", ".claude/skills/ship/SKILL.md", "AGENTS.md"]],
  ["the verifier harness", ["scripts/pstack-verifier.mjs", "tests/pstack-verifier.test.cjs"]],
  ["CI workflows", [".github/workflows/ci-tests.yml", ".github/scripts/repro-first.mjs"]],
  ["test duration weights", ["config/test-duration-weights.json"]],
]) {
  test(`${name} still pass as no user path once checks are green`, async () => {
    const verifier = await load();
    const { decide, hasAppPath, selectPlan, settleWaiting } = verifier;
    assert.equal(hasAppPath(files), false);
    const selected = selectPlan(files, false);
    assert.equal(selected.reason, "no user path: non-app files only");
    const empty = plan(files, selected);
    assert.equal(decide({ model: {}, plan: empty, evidence: null, binding, checksPassed: true }).verdict, "PASS+NOTES");
    assert.deepEqual(decide({ model: {}, plan: empty, evidence: null, binding, checksPassed: false, checksPending: true }), { verdict: "PENDING", notes: "waiting for required checks" });
    assert.equal(settleWaiting({ ...green(verifier), now: Date.parse("2026-12-02T10:00:00Z") }).state, "success");
    assert.equal(decide({ model: {}, plan: empty, evidence: null, binding, checksPassed: false }).verdict, "FAIL");
  });
}

test("the policy records that no login bypasses the verifier and the merge guard refuses an admin merge", () => {
  const policy = yaml.load(read("docs/ci-policy.yml"));
  const ruleset = policy.policies.production_ruleset;
  assert.deepEqual(ruleset.required_status_checks, ["pstack-verifier"]);
  assert.deepEqual(ruleset.bypass_actors, []);
  assert.deepEqual(ruleset.merge_guard.refuses, ["gh pr merge --admin", "gh api pulls/<n>/merge", "gh api graphql mergePullRequest"]);
  assert.equal(ruleset.merge_guard.requires, "newest pstack-verifier status from hypertask-runners[bot] is success on the head the merge is pinned to");
  const guard = read(".claude/skills/ship/scripts/gh-merge-guard");
  assert.match(guard, /--admin is refused/);
  const check = read(".claude/skills/ship/scripts/ship-check");
  assert.match(check, /check_verifier "\$pr"/);
});
