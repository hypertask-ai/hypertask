const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const yaml = require("js-yaml");

const root = path.resolve(__dirname, "..");
const read = (file) => yaml.load(readFileSync(path.join(root, file), "utf8"));
const policy = read("docs/ci-policy.yml");
const workflows = Object.fromEntries(readdirSync(path.join(root, ".github/workflows"))
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => [`.github/workflows/${file}`, read(`.github/workflows/${file}`)]));
const scoped = [".github/workflows/dependabot-lane.yml"];
const prEvents = ["pull_request", "pull_request_target"];

function policyProducers(value, context) {
  if (!value || typeof value !== "object") return [];
  const contexts = [value.context, ...(value.published_statuses ?? [])];
  return [
    ...(contexts.includes(context) && value.workflow ? [value.workflow] : []),
    ...Object.values(value).flatMap((child) => policyProducers(child, context)),
  ];
}

function assertRequiredUngated(candidate, dependencies = []) {
  const contexts = new Set([
    ...policy.required_checks.contexts,
    ...policy.required_checks.automerge_also_requires,
    ...policy.policies.production_ruleset.required_status_checks,
    ...dependencies,
  ]);
  assert.ok(contexts.size, "the policy must declare required checks");
  const protectedFiles = new Set();
  for (const context of contexts) {
    const producers = new Set(policyProducers(policy, context));
    for (const [file, workflow] of Object.entries(candidate)) {
      if (Object.entries(workflow.jobs).some(([id, job]) => (job.name ?? id) === context)) producers.add(file);
    }
    assert.ok(producers.size, `${context}: no workflow publisher found; declare it in docs/ci-policy.yml`);
    for (const file of producers) protectedFiles.add(file);
  }
  for (const file of protectedFiles) {
    const workflow = candidate[file];
    assert.ok(workflow, `${file}: required workflow is missing`);
    for (const event of prEvents) {
      for (const filter of ["paths", "paths-ignore"]) {
        assert.equal(Object.hasOwn(workflow.on?.[event] ?? {}, filter), false, `${file}: required check gated by ${event}.${filter}`);
      }
    }
    for (const name of workflow.on?.workflow_run?.workflows ?? []) {
      const upstream = Object.entries(candidate).filter(([, entry]) => entry.name === name);
      assert.ok(upstream.length, `${file}: missing upstream workflow ${name}`);
      for (const [upstreamFile] of upstream) protectedFiles.add(upstreamFile);
    }
  }
}

test("required checks and their PR request workflows never use path filters", async () => {
  const { REQUIRED_CI_CONTEXTS } = await import("../scripts/pstack-verifier.mjs");
  assertRequiredUngated(workflows, REQUIRED_CI_CONTEXTS);
});

test("the deadlock guard rejects both filters on native, published and upstream checks", async () => {
  const { REQUIRED_CI_CONTEXTS } = await import("../scripts/pstack-verifier.mjs");
  for (const [file, event] of [
    [".github/workflows/ci-tests.yml", "pull_request"],
    [".github/workflows/pr-guards-trusted.yml", "pull_request_target"],
    [".github/workflows/pstack-verifier-request.yml", "pull_request"],
  ]) {
    for (const filter of ["paths", "paths-ignore"]) {
      const candidate = structuredClone(workflows);
      candidate[file].on[event][filter] = ["src/**"];
      assert.throws(() => assertRequiredUngated(candidate, REQUIRED_CI_CONTEXTS), /required check gated by/);
    }
  }
});

test("newly scoped workflows retain self coverage, helper coverage and bounded jobs", () => {
  for (const file of scoped) {
    const workflow = workflows[file];
    const events = prEvents.filter((event) => Object.hasOwn(workflow.on, event));
    assert.ok(events.length, `${file}: missing PR trigger`);
    for (const event of events) {
      const paths = workflow.on[event].paths;
      assert.ok(Array.isArray(paths) && paths.length > 0, `${file}: missing ${event}.paths`);
      assert.ok(paths.includes(file), `${file}: must cover its own workflow`);
      assert.ok(paths.includes(".github/scripts/dependabot-lane.cjs"));
      assert.ok(paths.includes("tests/workflow-path-filters.test.cjs"));
      assert.equal(workflow.on[event]["paths-ignore"], undefined);
    }
    assert.ok(Object.keys(workflow.jobs).length, `${file}: no jobs checked`);
    for (const [id, job] of Object.entries(workflow.jobs)) {
      const minutes = job["timeout-minutes"];
      assert.ok(Number.isInteger(minutes) && minutes > 0 && minutes < 360, `${file}/${id}: explicit timeout below 360 minutes required`);
    }
  }
});

test("Dependabot paths cover all configured npm directories but skip backend and unrelated tests", () => {
  const workflow = workflows[scoped[0]];
  const runsFor = (file) => workflow.on.pull_request_target.paths.some((pattern) => path.matchesGlob(file, pattern));
  for (const update of read(".github/dependabot.yml").updates) {
    assert.equal(update["package-ecosystem"], "npm", "extend the path contract for any new dependency ecosystem");
    for (const directory of update.directories ?? [update.directory]) {
      for (const manifest of ["package.json", "package-lock.json"]) {
        const file = path.posix.join(directory.replace(/^\//, ""), manifest);
        assert.equal(runsFor(file), true, file);
      }
    }
  }
  for (const file of [scoped[0], ".github/dependabot.yml", ".github/scripts/dependabot-lane.cjs", "tests/dependabot-lane.test.cjs", "tests/workflow-path-filters.test.cjs"]) {
    assert.equal(runsFor(file), true, file);
  }
  for (const file of ["src/app/api/tasks/route.ts", "src/lib/tasks.ts", "tests/tasks.test.cjs", "docs/ci.md", ".github/workflows/ci-tests.yml"]) {
    assert.equal(runsFor(file), false, file);
  }
  assert.deepEqual(workflow.on.pull_request_target.types, ["opened", "reopened", "synchronize", "ready_for_review"]);
  assert.deepEqual(workflow.on.pull_request_target.branches, ["production"]);
  assert.deepEqual(workflow.on.schedule, [{ cron: "*/15 * * * *" }]);
  assert.equal(Object.hasOwn(workflow.on, "workflow_dispatch"), true);
  assert.equal(workflow.on.workflow_dispatch, null);
  assert.equal(workflow.on.push, undefined);
});
