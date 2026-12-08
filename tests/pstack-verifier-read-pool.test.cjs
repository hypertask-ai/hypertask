const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const yaml = require("js-yaml");

const root = join(__dirname, "..");
const load = () => import("../scripts/pstack-verifier.mjs");
const read = (file) => yaml.load(readFileSync(join(root, file), "utf8"), { schema: yaml.JSON_SCHEMA });

test("reads carry the hypertask-ci token and writes keep the job token", async () => {
  const { readEnv, requestEnv } = await load();
  assert.equal(readEnv({ GH_TOKEN: "job-token", GH_READ_TOKEN: "ci-token" }).GH_TOKEN, "ci-token");
  assert.equal(readEnv({ GH_TOKEN: "job-token" }).GH_TOKEN, "job-token");
  const base = { GH_TOKEN: "job-token", GH_READ_TOKEN: "ci-token" };
  assert.equal(requestEnv(["api", "repos/acme/app/pulls/5"], base).GH_TOKEN, "ci-token");
  assert.equal(requestEnv(["api", "--method", "GET", "repos/acme/app/pulls/5"], base).GH_TOKEN, "ci-token");
  assert.equal(requestEnv(["api", "--method", "POST", "repos/acme/app/actions/runs/1/rerun"], base).GH_TOKEN, "job-token");
  assert.equal(requestEnv(["api", "-X", "PATCH", "repos/acme/app/pulls/5"], base).GH_TOKEN, "job-token");
});

test("every verifier job that reads GitHub mints the hypertask-ci token and passes it alongside the job token", () => {
  const workflow = read(".github/workflows/pstack-verifier.yml");
  for (const name of ["resolve", "plan", "judge"]) {
    const steps = workflow.jobs[name].steps;
    const mint = steps.find((step) => step.id === "ci-token");
    assert.match(mint.uses, /^actions\/create-github-app-token@[0-9a-f]{40}$/);
    assert.equal(mint["continue-on-error"], true);
    assert.deepEqual([mint.with["app-id"], mint.with["private-key"]], ["${{ secrets.CI_APP_ID }}", "${{ secrets.CI_APP_PRIVATE_KEY }}"]);
    const scopes = Object.entries(mint.with).filter(([key]) => key !== "app-id" && key !== "private-key");
    assert.deepEqual(scopes.map(([key]) => key).sort(), ["actions", "checks", "contents", "pull-requests", "statuses"].map((name) => `permission-${name}`));
    assert.equal(scopes.every(([, value]) => value === "read"), true);
    const runs = steps.filter((step) => String(step.run ?? "").includes("pstack-verifier.mjs") && step.env?.GH_TOKEN);
    assert.equal(runs.length > 0, true, name);
    for (const step of runs) {
      assert.equal(step.env.GH_TOKEN, "${{ github.token }}", name);
      assert.equal(step.env.GH_READ_TOKEN, "${{ steps.ci-token.outputs.token || github.token }}", name);
      assert.equal(steps.indexOf(mint) < steps.indexOf(step), true, name);
    }
  }
  assert.equal(JSON.stringify(workflow.jobs.drive).includes("secrets."), false);
});

test("the eval lane pins the same token-ladder ref as the verifier lanes", () => {
  const pins = (job) => job.steps.filter((step) => step.with?.repository === "valentinyeo/token-ladder").map((step) => step.with.ref);
  const trusted = read(".github/workflows/pstack-verifier.yml").jobs;
  const evalPins = pins(read(".github/workflows/pstack-verifier-eval.yml").jobs.eval);
  assert.deepEqual(evalPins, ["47c51b1319dfa188c02da589eea9997d4b63bf8a"]);
  assert.deepEqual([...new Set([...pins(trusted.plan), ...pins(trusted.judge)])], evalPins);
});
