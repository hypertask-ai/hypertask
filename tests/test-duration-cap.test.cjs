const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const yaml = require("js-yaml");

const root = path.resolve(__dirname, "..");
const load = () => import("../scripts/check-test-duration-cap.mjs");
const readJson = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const slow = "tests/slow.test.cjs";
const fast = "tests/fast.test.cjs";
const nowMs = Date.parse("2026-12-26T12:00:00Z");

const budgetWith = (overrides = {}) => ({
  maxSingleTestWorkMs: 45000,
  slowTestAllowlist: { [slow]: 90000 },
  weightsFreshness: { maxUnweightedTests: 3, warnUnweightedTests: 1, maxAgeDaysWarn: 7 },
  workflowBudgetsSec: { ciTestsP50: 360, ciTestsP90: 480, shardSkewRatio: 1.4, verifierP50: 360, verifierP90: 540 },
  ...overrides,
});

async function checkStatic({ budget = budgetWith(), unweighted = 0, source = "runs, 2026-12-26" } = {}) {
  const { checkStaticBudget } = await load();
  const extra = Array.from({ length: unweighted }, (_, index) => `tests/new-${index}.test.cjs`);
  return checkStaticBudget({
    budget,
    weights: { source, files: { [slow]: 80000, [fast]: 100 } },
    supportedTests: [slow, fast, ...extra],
    nowMs,
  });
}

test("a new slow test over the single test cap is rejected", async () => {
  const { checkDurationReport } = await load();
  const report = { files: [{ file: fast, durationMs: 45001, concurrency: 1 }] };
  assert.deepEqual(checkDurationReport(report, budgetWith()), {
    ok: false,
    violations: [{ file: fast, workMs: 45001, limitMs: 45000, allowlisted: false }],
    checkedCount: 1,
  });
});

test("an allowlisted test passes at its own cap and fails above it", async () => {
  const { checkDurationReport } = await load();
  const check = (durationMs) => checkDurationReport({ files: [{ file: slow, durationMs }] }, budgetWith());
  assert.equal(check(90000).ok, true);
  assert.deepEqual(check(90001).violations, [{ file: slow, workMs: 90001, limitMs: 90000, allowlisted: true }]);
});

test("pooled time is divided by concurrency, shared time is checked and lane totals are skipped", async () => {
  const { checkDurationReport } = await load();
  const report = {
    files: [
      { file: "tests/pooled.test.cjs", durationMs: 120000, concurrency: 3 },
      { file: "Shared Node lane 1/1", durationMs: 500000, concurrency: 1, lane: 1 },
      { file: "tests/unmeasured.test.cjs" },
      { durationMs: 99999 },
    ],
    sharedFiles: [{ file: "tests/shared.test.cjs", testMs: 60000 }],
  };
  const result = checkDurationReport(report, budgetWith());
  assert.equal(result.checkedCount, 2);
  assert.deepEqual(result.violations.map(({ file, workMs }) => [file, workMs]), [["tests/shared.test.cjs", 60000]]);
});

test("allowlist entries must name a committed test and sit above the single test cap", async () => {
  const deleted = await checkStatic({ budget: budgetWith({ slowTestAllowlist: { "tests/deleted.test.cjs": 90000 } }) });
  assert.equal(deleted.ok, false);
  assert.match(deleted.errors.join("\n"), /tests\/deleted\.test\.cjs/);
  for (const cap of [30000, 45000, null]) {
    const redundant = await checkStatic({ budget: budgetWith({ slowTestAllowlist: { [slow]: cap } }) });
    assert.equal(redundant.ok, false, String(cap));
    assert.match(redundant.errors.join("\n"), /tests\/slow\.test\.cjs/);
  }
});

test("missing or non-positive budget numbers are rejected", async () => {
  for (const overrides of [{ maxSingleTestWorkMs: 0 }, { weightsFreshness: undefined }, { workflowBudgetsSec: { ciTestsP50: -1 } }]) {
    assert.equal((await checkStatic({ budget: budgetWith(overrides) })).ok, false, JSON.stringify(overrides));
  }
});

test("unweighted tests warn first and fail above the maximum", async () => {
  const quiet = await checkStatic({ unweighted: 1 });
  assert.deepEqual([quiet.ok, quiet.warnings], [true, []]);
  const warned = await checkStatic({ unweighted: 2 });
  assert.equal(warned.ok, true);
  assert.match(warned.warnings.join("\n"), /^2 tests .*scripts\/test-duration-weights\.mjs/);
  const rejected = await checkStatic({ unweighted: 4 });
  assert.equal(rejected.ok, false);
  assert.match(rejected.errors.join("\n"), /^4 tests .*limit 3.*scripts\/test-duration-weights\.mjs/);
});

test("old duration weights warn without failing", async () => {
  const stale = await checkStatic({ source: "runs, 2026-12-01 and 2026-12-10" });
  assert.equal(stale.ok, true);
  assert.match(stale.warnings.join("\n"), /2026-12-10/);
  assert.deepEqual((await checkStatic({ source: "runs, 2026-12-01 and 2026-12-20" })).warnings, []);
});

test("the committed budget passes and CI runs both checks", async () => {
  const { checkStaticBudget } = await load();
  const { discoverTestFiles } = await import("../scripts/test-inventory.mjs");
  const { supported } = await discoverTestFiles({ root, testsRoot: path.join(root, "tests") });
  const result = checkStaticBudget({
    budget: readJson("config/ci-time-budget.json"),
    weights: readJson("config/test-duration-weights.json"),
    supportedTests: supported,
  });
  assert.deepEqual(result.errors, []);
  const { jobs } = yaml.load(readFileSync(path.join(root, ".github/workflows/ci-tests.yml"), "utf8"));
  const gates = jobs["ci-checks"].steps.find((step) => step.name === "Run independent static checks");
  assert.ok(gates.run.includes("node scripts/check-test-duration-cap.mjs --check-static"));
  const { steps } = jobs["ci-test"];
  const cap = steps.findIndex((step) => step.name === "Enforce single test duration cap");
  assert.equal(steps[cap - 1].id, "push-test");
  assert.equal(steps[cap].if, "steps.push-test.outcome == 'success'");
  assert.ok(steps[cap].run.includes("node scripts/check-test-duration-cap.mjs --report test-durations.json"));
});
