const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const yaml = require("js-yaml");

const root = path.resolve(__dirname, "..");
const workflow = yaml.load(readFileSync(path.join(root, ".github/workflows/rigor-and-formal-gates.yml"), "utf8"));
const commands = (job) => workflow.jobs[job].steps.map((step) => step.run).filter(Boolean);

test("both gates run on every pull request to production, drafts and all paths included", () => {
  assert.deepEqual(Object.keys(workflow.on), ["pull_request"]);
  assert.deepEqual(workflow.on.pull_request, {
    branches: ["production"],
    types: ["opened", "synchronize", "reopened", "ready_for_review"],
  });
  assert.deepEqual(Object.keys(workflow.jobs), ["rigor-no-regression", "formal-verification"]);
  for (const [name, job] of Object.entries(workflow.jobs)) {
    assert.equal(job.if, undefined, name);
    assert.equal(job["continue-on-error"], undefined, name);
    for (const step of job.steps) {
      assert.equal(step.if, undefined, name);
      assert.equal(step["continue-on-error"], undefined, name);
    }
  }
});

test("candidate code runs with a read-only token and pinned actions", () => {
  assert.deepEqual(workflow.permissions, { contents: "read" });
  for (const [name, job] of Object.entries(workflow.jobs)) {
    assert.equal(job.permissions, undefined, name);
    const actions = job.steps.filter((step) => step.uses);
    assert.equal(actions.length, 2, name);
    for (const step of actions) assert.match(step.uses, /^actions\/(?:checkout|setup-node)@[0-9a-f]{40}$/, name);
    assert.equal(actions[0].with["persist-credentials"], false, name);
  }
});

test("rigor is compared with the production commit the pull request merges into", () => {
  assert.equal(workflow.jobs["rigor-no-regression"].steps[0].with["fetch-depth"], 2);
  assert.deepEqual(commands("rigor-no-regression"), [
    'git fetch --no-tags --depth=1 origin "+$(git rev-parse HEAD^1):refs/remotes/origin/production"',
    "node scripts/check-rigor.mjs --no-regression origin/production",
  ]);
});

test("every formal model is checked, not a chosen subset", () => {
  assert.deepEqual(commands("formal-verification"), ["node scripts/formal-verification/run.mjs"]);
});

test("a lower rigor score fails the pull request in the verifier", async () => {
  const { REQUIRED_CI_CONTEXTS, emptyPlanGate } = await import("../scripts/pstack-verifier.mjs");
  const runs = (rigor) => REQUIRED_CI_CONTEXTS.map((name) => ({ name, conclusion: name === "rigor-no-regression" ? rigor : "success" }));
  assert.deepEqual(emptyPlanGate({ runs: runs("success"), statuses: [] }), { checksPassed: true, checksPending: false, failed: false });
  assert.deepEqual(emptyPlanGate({ runs: runs("failure"), statuses: [] }), { checksPassed: false, checksPending: false, failed: true });
});
