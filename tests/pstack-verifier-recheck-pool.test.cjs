const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const yaml = require("js-yaml");
const { buildMarker } = require("../scripts/lib/pstack-compare.cjs");

const root = join(__dirname, "..");
const recheck = () => import("../.github/scripts/pstack-verifier-recheck.mjs");

const REPO = "acme/app";
const BASE = "c".repeat(40);
const OLD_BASE = "b".repeat(40);
const TREE = "f".repeat(40);
const WAIT_SHA = "a".repeat(40);
const DRIFT_SHA = "d".repeat(40);
const ALIGNED_SHA = "e".repeat(40);
const WAIT_RUN = "44324338876";
const DRIFT_RUN = "44324338877";
const BOT = "github-actions[bot]";

const verifier = (target, state) => ({
  context: "pstack-verifier",
  state,
  description: state === "pending" ? "waiting for required checks" : null,
  target_url: `https://github.com/${REPO}/actions/runs/${target}`,
  updated_at: "2026-01-01T00:00:00Z",
});

const pulls = [
  { number: 1, state: "open", base: { ref: "production", sha: BASE }, head: { sha: WAIT_SHA } },
  { number: 2, state: "open", base: { ref: "production", sha: BASE }, head: { sha: DRIFT_SHA } },
  { number: 3, state: "open", base: { ref: "production", sha: BASE }, head: { sha: ALIGNED_SHA } },
];

const cached = {
  [WAIT_SHA]: [verifier(WAIT_RUN, "pending")],
  [DRIFT_SHA]: [verifier(DRIFT_RUN, "success")],
  [ALIGNED_SHA]: [verifier(DRIFT_RUN, "success")],
};

const comments = {
  2: [{ user: { login: BOT }, body: buildMarker({ run: DRIFT_RUN, attempt: 1, head: DRIFT_SHA, tree: TREE, base: OLD_BASE }) }],
  3: [{ user: { login: BOT }, body: buildMarker({ run: DRIFT_RUN, attempt: 1, head: ALIGNED_SHA, tree: TREE, base: BASE }) }],
};

function recordedGh(rows, fallbackStatus) {
  const calls = [];
  const writes = [];
  const call = (args) => {
    const url = args.join(" ");
    calls.push(url);
    if (args.includes("--method")) {
      writes.push(url);
      return "";
    }
    if (url === `api repos/${REPO}/pulls?state=open&base=production&per_page=100&page=1`) return JSON.stringify(rows);
    if (url.endsWith("/statuses")) return JSON.stringify(fallbackStatus);
    if (/\/actions\/runs\/\d+$/.test(url)) return JSON.stringify({ path: ".github/workflows/pstack-verifier.yml" });
    if (url.includes("pstack-verifier-request.yml/runs")) return JSON.stringify({ workflow_runs: [{ id: 77 }] });
    if (url.includes("/comments")) return JSON.stringify(comments[url.split("/issues/")[1].split("/")[0]] ?? []);
    throw new Error(`unexpected gh call: ${url}`);
  };
  return { call, calls, writes };
}

test("the sweep reads statuses once through the batch and reuses them for the wait and the drift", async () => {
  const { sweep } = await recheck();
  const { call, calls, writes } = recordedGh(pulls, []);
  const batches = [];
  const batch = (options) => {
    batches.push(options);
    return { exitCode: 0, map: cached };
  };
  await sweep(REPO, call, { batch, env: { GH_TOKEN: "actions-token", GH_READ_TOKEN: "app-token" } });
  assert.equal(batches.length, 1);
  assert.deepEqual([batches[0].repository, batches[0].env.GH_TOKEN], [REPO, "app-token"]);
  assert.equal(calls.some((url) => url.includes("/statuses")), false);
  assert.deepEqual(writes.sort(), [
    `api --method POST repos/${REPO}/actions/runs/${DRIFT_RUN}/rerun`,
    `api --method POST repos/${REPO}/actions/runs/77/rerun`,
  ].sort());
});

test("the sweep falls back to one status read per pull request when the batch fails", async () => {
  const { sweep } = await recheck();
  const { call, calls } = recordedGh(pulls, [verifier(DRIFT_RUN, "success")]);
  const batch = () => ({ exitCode: 1, error: "GitHub status batch returned errors" });
  await sweep(REPO, call, { batch, env: { GH_TOKEN: "actions-token" } });
  assert.equal(calls.filter((url) => url.endsWith("/statuses")).length, pulls.length);
});

test("reads carry the hypertask-ci token and writes keep the job token", async () => {
  const { readEnv } = await recheck();
  assert.equal(readEnv({ GH_TOKEN: "job-token", GH_READ_TOKEN: "ci-token" }).GH_TOKEN, "ci-token");
  assert.equal(readEnv({ GH_TOKEN: "job-token" }).GH_TOKEN, "job-token");
});

test("the recheck workflow mints the hypertask-ci read token for its unpooled sweep", () => {
  const workflow = yaml.load(readFileSync(join(root, ".github/workflows/pstack-verifier-recheck.yml"), "utf8"));
  const steps = workflow.jobs.recheck.steps;
  const mint = steps.find((step) => step.id === "ci-token");
  assert.match(mint.uses, /^actions\/create-github-app-token@[0-9a-f]{40}$/);
  assert.equal(mint["continue-on-error"], true);
  assert.deepEqual(mint.with, {
    "app-id": "${{ secrets.CI_APP_ID }}",
    "private-key": "${{ secrets.CI_APP_PRIVATE_KEY }}",
  });
  const run = steps.find((step) => String(step.run ?? "").includes(".github/scripts/pstack-verifier-recheck.mjs"));
  assert.equal(run.env.GH_TOKEN, "${{ github.token }}");
  assert.equal(run.env.GH_READ_TOKEN, "${{ steps.ci-token.outputs.token || github.token }}");
  assert.equal(steps.indexOf(mint) < steps.indexOf(run), true);
  assert.deepEqual(workflow.permissions, {});
});
