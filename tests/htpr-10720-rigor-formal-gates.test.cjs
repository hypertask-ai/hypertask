const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const test = require("node:test");
const yaml = require("js-yaml");
const { ciReply, requiredCi } = require("./helpers/required-ci.cjs");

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

test("production's checker compares rigor with the production commit the pull request merges into", () => {
  assert.equal(workflow.jobs["rigor-no-regression"].steps[0].with["fetch-depth"], 2);
  assert.deepEqual(commands("rigor-no-regression"), [
    'git fetch --no-tags --depth=1 origin "+$(git rev-parse HEAD^1):refs/remotes/origin/production"',
    "git checkout origin/production -- scripts/check-rigor.mjs",
    "node scripts/check-rigor.mjs --no-regression origin/production",
  ]);
});

test("every formal model is checked, not a chosen subset", () => {
  assert.deepEqual(commands("formal-verification"), ["node scripts/formal-verification/run.mjs"]);
});

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const TREE = "c".repeat(40);
const binding = { sha: HEAD, run: "9", attempt: "1" };
const verifierModel = "deepseek/deepseek-v4.1-flash";
const planOf = (extra) => ({ ...binding, actions: [], expect: [], authorFamilies: ["claude"], verifierModel, filesTruncated: false, ...extra });
const openBoard = { op: "goto", path: "/inbox" };
const driven = { steps: [{ action: openBoard, ok: true, error: "" }], expects: [], navigations: [{ url: "http://127.0.0.1:3100/inbox", status: 200 }], offOrigin: [] };
const judgedJourney = ({ judgeJourneys }, journey, extra = {}) => judgeJourneys({
  plan: planOf({ files: ["src/app/inbox/page.tsx"], journeys: [{ journey, actions: [openBoard], expect: [] }], ...extra }),
  evidence: { ...binding, journeys: [{ journey, ...driven }] },
  picked: { model: verifierModel },
  ask: () => ({ verdict: "PASS", notes: "" }),
  work: "",
});

const PLAN_SHAPES = [
  {
    name: "empty plan",
    comment: /^PASS\+NOTES: no app path: no user path/,
    judge: ({ decide }, gate) => decide({ plan: planOf({ reason: "no user path", files: ["docs/ci.md"] }), evidence: null, binding, ...gate }),
  },
  {
    name: "actions-only plan",
    comment: /^PASS\. Run time/,
    judge: ({ decide }) => decide({ model: { verdict: "PASS", notes: "" }, plan: planOf({ actions: [openBoard], files: ["src/app/inbox/page.tsx"] }), evidence: { ...binding, ...driven }, binding }),
  },
  {
    name: "journeys plan",
    comment: /^PASS\. Run time/,
    judge: (verifier) => judgedJourney(verifier, "change:primary"),
  },
  {
    name: "bug fix with a repro journey",
    comment: /^PASS\. Run time/,
    judge: (verifier) => judgedJourney(verifier, "change:repro", { bugfix: true }),
  },
  {
    name: "bug fix proved by repro-first",
    comment: /^PASS\+NOTES: no user path: repro-first shows/,
    judge: ({ decide }, gate) => decide({ plan: planOf({ bugfix: true, reason: "no user path: server startup only", files: ["src/lib/startup/register.ts"] }), evidence: null, binding, ...gate, reproFirstPassed: true }),
  },
];

const WAITING = "waiting for required checks";
const oneCheck = (conclusion) => (contexts) => contexts.map((name) => ({ [name]: conclusion }));
const CI_STATES = [
  { name: "all green", cases: () => [{}], state: "success" },
  { name: "one red", cases: oneCheck("failure"), state: "failure" },
  { name: "one pending", cases: oneCheck(null), state: "pending" },
  { name: "one missing", cases: oneCheck("missing"), state: "pending" },
];

async function postVerdict({ postCommand }, verdict, ci) {
  const work = mkdtempSync(path.join(tmpdir(), "pstack-required-ci-"));
  const env = { GH_TOKEN: "actions-token", GITHUB_REPOSITORY: "acme/app", HEAD_SHA: HEAD, GITHUB_RUN_ID: binding.run, GITHUB_RUN_ATTEMPT: binding.attempt, PR: "5", WORK: work, RUN_STARTED_AT: "2026-12-27T12:00:00.000Z" };
  const previous = Object.keys(env).map((key) => [key, process.env[key]]);
  Object.assign(process.env, env);
  mkdirSync(path.join(work, "verdict"));
  writeFileSync(path.join(work, "verdict", "verdict.json"), JSON.stringify({ ...verdict, ...binding, baseSha: BASE, tree: TREE, authorFamilies: ["claude"], verifierModel }));
  const commit = `repos/acme/app/commits/${HEAD}`;
  const replies = {
    "repos/acme/app/pulls/5": { state: "open", draft: false, base: { ref: "production", sha: BASE }, head: { sha: HEAD, repo: { full_name: "acme/app" } } },
    [`${commit}/statuses`]: [{ context: "pstack-verifier", creator: { login: "hypertask-runners[bot]" }, state: "pending", description: "Planning a user check", target_url: "https://github.com/acme/app/actions/runs/9/attempts/1" }],
  };
  const statuses = [];
  const comments = [];
  try {
    await postCommand({
      now: Date.parse("2026-12-27T12:12:00.000Z"),
      token: "app-token",
      fetch: async (url, options) => {
        (String(url).endsWith("/comments") ? comments : statuses).push(JSON.parse(options.body));
        return { ok: true };
      },
      gh: ([, url]) => {
        const reply = ciReply(url, commit, ci) ?? (replies[url] && JSON.stringify(replies[url]));
        if (!reply) throw new Error(`unexpected gh call: ${url}`);
        return reply;
      },
    });
  } finally {
    for (const [key, value] of previous) value === undefined ? delete process.env[key] : (process.env[key] = value);
    rmSync(work, { recursive: true, force: true });
  }
  assert.equal(statuses.length, 1);
  return { status: statuses[0], comments };
}

for (const shape of PLAN_SHAPES) {
  for (const ciState of CI_STATES) {
    test(`${shape.name}, required checks ${ciState.name}: posts ${ciState.state}`, async () => {
      const verifier = await import("../scripts/pstack-verifier.mjs");
      for (const conclusions of ciState.cases(verifier.REQUIRED_CI_CONTEXTS)) {
        const label = JSON.stringify(conclusions);
        const ci = requiredCi(verifier.REQUIRED_CI_CONTEXTS, conclusions);
        const { checksPassed, checksPending, failed } = verifier.emptyPlanGate(ci);
        const verdict = await shape.judge(verifier, { checksPassed, checksPending: checksPending || failed });
        const { status, comments } = await postVerdict(verifier, verdict, ci);
        assert.equal(status.state, ciState.state, label);
        if (ciState.state === "failure") assert.equal(status.description, "FAIL: required check failed", label);
        if (ciState.state === "pending") {
          assert.equal(status.description, WAITING, label);
          assert.deepEqual(comments, [], label);
        } else {
          assert.equal(comments.length, 1, label);
          assert.match(comments[0].body, ciState.state === "success" ? shape.comment : /^FAIL: /, label);
        }
      }
    });
  }
}
