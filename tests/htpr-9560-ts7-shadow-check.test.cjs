const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const yaml = require("js-yaml");

const workflow = () => yaml.load(readFileSync(".github/workflows/ci-tests.yml", "utf8"));
const shadow = (ci) => ci.jobs["ts7-shadow"];
const comparison = (ci) => shadow(ci).steps.find((step) => step.name === "Compare tsc and TypeScript 7 shadow timings and parity");

test("HTPR-9560 adds a non-blocking TypeScript 7 shadow job on GitHub-hosted runners", () => {
  const ci = workflow();
  const job = shadow(ci);
  assert.ok(job, "the ts7-shadow job exists");
  assert.equal(job["runs-on"], "ubuntu-latest");
  assert.equal(job["continue-on-error"], true);
  assert.ok(job["timeout-minutes"] > 0);
  assert.equal(job.needs, "ci-prepare");
  assert.equal(job.if, "needs.ci-prepare.outputs.run_tests == 'true'");
  assert.deepEqual(job.permissions, { contents: "read" });
  assert.equal(job.steps.some((step) => String(step.uses ?? "").includes("self-hosted")), false);
});

test("HTPR-9560 shadow job runs pinned tsgo against tsc and prints timing plus parity", () => {
  const ci = workflow();
  const step = comparison(ci);
  assert.ok(step, "the comparison step exists");
  assert.equal(step["continue-on-error"], undefined);
  assert.match(step.run, /npx tsc --noEmit/);
  assert.match(step.run, /date \+%s%3N/);
  assert.match(step.run, /@typescript\/native-preview@7\.0\.0-dev\.\d{8}\.\d+/);
  assert.match(step.run, /--noEmit/);
  assert.match(step.run, /GITHUB_STEP_SUMMARY/);
  assert.match(step.run, /Parity: diagnostics/);
  assert.match(step.run, /tsc_ms/);
  assert.match(step.run, /tsgo_ms/);
});

test("HTPR-9560 captures failing compiler statuses instead of exiting under errexit", () => {
  const ci = workflow();
  const run = comparison(ci).run;
  assert.match(run, /^\s*set \+e\s*$/m);
  const noErrexit = run.slice(run.search(/^\s*set \+e\s*$/m));
  assert.match(noErrexit, /npx tsc --noEmit[^\n]*\n\s*tsc_status=\$\?/);
  assert.match(noErrexit, /\$tsgo_bin"? --noEmit[^\n]*\n\s*tsgo_status=\$\?/);
});

test("HTPR-9560 installs the shadow compiler before starting its timer", () => {
  const ci = workflow();
  const run = comparison(ci).run;
  const installAt = run.search(/npm install[^\n]*@typescript\/native-preview@7\.0\.0-dev\.\d{8}\.\d+/);
  const tsgoTimerAt = run.search(/tsgo_started=\$\(date \+%s%3N\)/);
  assert.ok(installAt >= 0, "the shadow compiler is installed explicitly");
  assert.ok(tsgoTimerAt >= 0, "the tsgo timer exists");
  assert.ok(installAt < tsgoTimerAt, "install happens before the tsgo timer starts");
  const timedBlock = run.slice(tsgoTimerAt);
  assert.doesNotMatch(timedBlock, /npx[^\n]*@typescript\/native-preview/);
});

test("HTPR-9560 leaves the existing required type check unchanged", () => {
  const ci = workflow();
  const checks = ci.jobs["ci-checks"];
  assert.equal(checks["continue-on-error"], undefined);
  const launcher = checks.steps.find((step) => step.name === "Run independent static checks");
  assert.ok(launcher, "the static checks launcher still exists");
  assert.match(launcher.run, /npx tsc --noEmit --incremental --tsBuildInfoFile \.cache\/tsc\/tsbuildinfo/);
  assert.equal(ci.jobs["ci-tests"].needs.includes("ci-checks"), true);
  assert.equal(ci.jobs["ci-tests"].needs.includes("ts7-shadow"), false);
});
