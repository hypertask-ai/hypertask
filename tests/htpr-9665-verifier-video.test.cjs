const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const yaml = require("js-yaml");
const video = require("../scripts/lib/pstack-video.cjs");
const { ciReply, requiredCi } = require("./helpers/required-ci.cjs");

const load = () => import("../scripts/pstack-verifier.mjs");
const binding = { sha: "a".repeat(40), run: "9", attempt: "1" };
const BEFORE = "https://github.com/acme/app/actions/runs/9/artifacts/101";
const AFTER = "https://github.com/acme/app/actions/runs/9/artifacts/102";
const screen = { journey: "change:primary", actions: [{ op: "goto", path: "/inbox" }], expect: [] };
const apiOnly = { journey: "change:primary", actions: [{ op: "api", method: "GET", path: "/api/tasks", expectStatus: 200 }], expect: [] };
const area = { journey: "area:inbox", page: "inbox", actions: [{ op: "goto", path: "/inbox" }], expect: [] };
const planFor = (journeys, extra = {}) => ({ ...binding, actions: journeys[0]?.actions ?? [], expect: [], authorFamilies: ["deepseek"], verifierModel: "deepseek/deepseek-v4.1-flash", viewports: ["desktop", "phone"], files: ["src/app/inbox/page.tsx"], journeys, ...extra });
const passed = (item, viewport) => ({ journey: item.journey, viewport, steps: item.actions.map((action) => ({ action, ok: true, error: "" })), expects: [], navigations: [{ url: "http://127.0.0.1:3000/inbox", status: 200 }], offOrigin: [] });
const headFor = (journeys) => ({ ...binding, journeys: journeys.flatMap((item) => ["desktop", "phone"].map((viewport) => passed(item, viewport))) });

test("a change counts as visible only for UI files, never for tests, data or server code", () => {
  assert.deepEqual(video.uiFiles([
    "src/app/inbox/page.tsx",
    "./src/app/inbox/page.tsx",
    "src/styles/tokens.css",
    "src/app/api/tasks/route.ts",
    "src/utils/controllers/task.ts",
    "src/components/__tests__/Card.tsx",
    "tests/inbox.test.cjs",
    "docs/inbox.md",
    "package.json",
  ]), ["src/app/inbox/page.tsx", "src/styles/tokens.css"]);
});

test("only a visible change with a screen journey asks for a before and after video", async () => {
  const { visibleChange } = await load();
  assert.equal(visibleChange(planFor([screen])), true);
  assert.equal(visibleChange(planFor([screen], { files: ["src/app/api/tasks/route.ts"] })), false);
  assert.equal(visibleChange(planFor([apiOnly])), false);
  assert.equal(visibleChange(planFor([area])), false);
  assert.equal(visibleChange(planFor([], { reason: "no user path" })), false);
  assert.equal(visibleChange(planFor([screen], { files: [".github/workflows/ci.yml", "scripts/run.mjs"] })), false);
  assert.equal(visibleChange(planFor([screen], { unevaluated: "no other-family verifier configured" })), false);
  assert.equal(visibleChange(planFor([screen], { fail: "preview did not start" })), false);
  assert.equal(visibleChange(planFor([screen], { botLogin: "dependabot[bot]" })), false);
});

test("a visible change drives its change journey on production on every size for the before video", async () => {
  const { baseRedrivePlan, readPlan } = await load();
  const plan = planFor([screen, area], { visible: true });
  const before = baseRedrivePlan(plan, headFor([screen, area]));
  assert.deepEqual(before.journeys.map((item) => item.journey), ["change:primary"]);
  assert.equal(before.journeys[0].viewports, undefined);
  assert.deepEqual(before.viewports, ["desktop", "phone"]);
  assert.equal(before.visible, true);
  assert.equal(readPlan(JSON.stringify(before), binding).visible, true);
  assert.equal(baseRedrivePlan(planFor([screen, area]), headFor([screen, area])), null);
  assert.equal(baseRedrivePlan(plan, { ...binding, preview: "down", journeys: [] }), null);
});

test("a visible repro split by screen size keeps its phone steps in the before drive", async () => {
  const { baseRedrivePlan, readPlan } = await load();
  const desktop = { actions: [{ op: "goto", path: "/chat" }, { op: "click", text: "Auto" }], expect: [] };
  const phone = { actions: [{ op: "goto", path: "/chat" }, { op: "click", text: "Choose AI model" }], expect: [] };
  const repro = { journey: "change:repro", ...desktop, byViewport: { desktop, phone } };
  const phoneRun = { ...passed({ ...repro, ...phone }, "phone"), steps: phone.actions.map((action, index) => ({ action, ok: index === 0, error: index ? "not found" : "" })) };
  const before = baseRedrivePlan(planFor([repro], { visible: true, bugfix: true }), { ...binding, journeys: [passed(repro, "desktop"), phoneRun] });
  assert.deepEqual(before.journeys.map((item) => item.journey), ["change:repro"]);
  assert.deepEqual(before.journeys[0].byViewport, { desktop, phone });
  assert.equal(before.journeys[0].viewports, undefined);
  assert.deepEqual(before.viewports, ["desktop", "phone"]);
  assert.deepEqual(readPlan(JSON.stringify(before), binding).journeys[0].byViewport, { desktop, phone });
});

test("a missing video encoder turns recording off and the drive still opens a page", async () => {
  const { openLane } = await load();
  const calls = [], closed = [];
  const page = { id: "page" };
  const encoderMissing = {
    newContext: async (options) => {
      calls.push(options);
      if (options.recordVideo) throw new Error("Executable doesn't exist at /ms-playwright/ffmpeg-1011/ffmpeg-linux");
      return { newPage: async () => page, close: async () => {} };
    },
  };
  const lane = await openLane(encoderMissing, { viewport: { width: 1440, height: 900 }, serviceWorkers: "block" }, "/tmp/video/desktop");
  assert.equal(lane.page, page);
  assert.deepEqual(calls.map((options) => options.recordVideo?.dir ?? ""), ["/tmp/video/desktop", ""]);
  assert.deepEqual(calls[0].recordVideo.size, { width: 1440, height: 900 });
  assert.equal(calls[1].serviceWorkers, "block");

  calls.length = 0;
  const pageFails = {
    newContext: async (options) => {
      calls.push(options);
      return { newPage: async () => { if (options.recordVideo) throw new Error("video recorder failed"); return page; }, close: async () => { closed.push(Boolean(options.recordVideo)); } };
    },
  };
  assert.equal((await openLane(pageFails, { viewport: { width: 390, height: 844 } }, "/tmp/video/phone")).page, page);
  assert.deepEqual(closed, [true]);

  calls.length = 0;
  await openLane(pageFails, { viewport: { width: 390, height: 844 } });
  assert.deepEqual(calls.map((options) => "recordVideo" in options), [false]);
});

test("a visible pass without both videos becomes a pass with notes and other verdicts stand", () => {
  const both = { before: BEFORE, after: AFTER };
  assert.deepEqual(video.videoGate({ verdict: "PASS", notes: "" }, both), { verdict: "PASS", notes: "" });
  assert.deepEqual(video.videoGate({ verdict: "PASS", notes: "" }, { before: BEFORE, after: "" }), { verdict: "PASS+NOTES", notes: "the after video was not recorded" });
  assert.deepEqual(video.videoGate({ verdict: "PASS+NOTES", notes: "area:inbox also fails on production" }, { before: "", after: "" }), { verdict: "PASS+NOTES", notes: "the before and after video was not recorded area:inbox also fails on production" });
  assert.deepEqual(video.videoGate({ verdict: "PASS", notes: "" }, null), { verdict: "PASS", notes: "" });
  for (const verdict of ["FAIL", "UNEVALUATED", "PENDING"]) assert.deepEqual(video.videoGate({ verdict, notes: "x" }, { before: "", after: "" }), { verdict, notes: "x" });
});

test("only GitHub artifact links survive as video links", () => {
  assert.deepEqual(video.readVideos({ before: BEFORE, after: "https://evil.example/actions/runs/9/artifacts/1" }), { before: BEFORE, after: "" });
  assert.deepEqual(video.readVideos({ before: `${BEFORE}\n@everyone`, after: "javascript:alert(1)" }), { before: "", after: "" });
  assert.deepEqual(video.readVideos(undefined), { before: "", after: "" });
  assert.equal(video.videoLines(null), "");
  assert.equal(video.videoLines({ before: BEFORE, after: "" }), `Before video: ${BEFORE}\nAfter video: not recorded.`);
});

async function postWith(t, saved) {
  const { postCommand, REQUIRED_CI_CONTEXTS } = await load();
  const sha = "a".repeat(40);
  const work = mkdtempSync(join(tmpdir(), "pstack-video-post-"));
  const env = { GH_TOKEN: "t", GITHUB_REPOSITORY: "acme/app", HEAD_SHA: sha, GITHUB_RUN_ID: "9", GITHUB_RUN_ATTEMPT: "1", PR: "5", WORK: work, RUN_STARTED_AT: "2026-11-17T12:00:00.000Z" };
  const previous = Object.keys(env).map((key) => [key, process.env[key]]);
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of previous) value === undefined ? delete process.env[key] : (process.env[key] = value); rmSync(work, { recursive: true, force: true }); });
  mkdirSync(join(work, "verdict"));
  writeFileSync(join(work, "verdict", "verdict.json"), JSON.stringify({ verdict: "PASS", notes: "", sha, run: "9", attempt: "1", authorFamilies: ["grok"], verifierModel: "deepseek/deepseek-v4.1-flash", ...saved }));
  const posts = [];
  const pull = { state: "open", draft: false, base: { ref: "production" }, head: { sha, repo: { full_name: "acme/app" } } };
  const statuses = [{ context: "pstack-verifier", creator: { login: "hypertask-runners[bot]" }, target_url: "https://github.com/acme/app/actions/runs/9/attempts/1" }];
  await postCommand({
    now: Date.parse("2026-11-17T12:12:00.000Z"),
    token: "app-token",
    fetch: async (_url, options) => { posts.push(JSON.parse(options.body)); return { ok: true }; },
    gh: (args) => {
      if (args[1] === "repos/acme/app/pulls/5") return JSON.stringify(pull);
      if (args[1] === `repos/acme/app/commits/${sha}/statuses`) return JSON.stringify(statuses);
      const ci = ciReply(args[1], `repos/acme/app/commits/${sha}`, requiredCi(REQUIRED_CI_CONTEXTS));
      if (ci) return ci;
      throw new Error(`unexpected gh call: ${args}`);
    },
  });
  return posts;
}

test("the verdict comment links the before and after video of a visible change", async (t) => {
  const posts = await postWith(t, { videos: { before: BEFORE, after: AFTER } });
  assert.equal(posts[0].state, "success");
  assert.equal(posts[1].body, `PASS. Run time 12 min.\n\nBefore video: ${BEFORE}\nAfter video: ${AFTER}`);
});

test("the verdict comment of a change with no video names no video", async (t) => {
  const posts = await postWith(t, {});
  assert.equal(posts[1].body, "PASS. Run time 12 min.");
});

test("a forged video link in the verdict never reaches the comment", async (t) => {
  const posts = await postWith(t, { videos: { before: "https://evil.example/x.webm", after: AFTER } });
  assert.equal(posts[1].body, `PASS. Run time 12 min.\n\nBefore video: not recorded.\nAfter video: ${AFTER}`);
});

test("the workflow uploads each video on its own and hands both links to the judge", () => {
  const trusted = yaml.load(readFileSync(".github/workflows/pstack-verifier.yml", "utf8"), { schema: yaml.JSON_SCHEMA });
  const drive = trusted.jobs.drive, judge = trusted.jobs.judge;
  const after = drive.steps.find((step) => step.id === "after-video");
  assert.equal(drive.outputs.video, "${{ steps.after-video.outputs.artifact-url }}");
  assert.equal(after.if, "always()");
  assert.match(after.uses, /^actions\/upload-artifact@[0-9a-f]{40}$/);
  assert.deepEqual([after.with.name, after.with["if-no-files-found"], after.with.path], ["pstack-video-after-${{ github.run_id }}-${{ github.run_attempt }}", "ignore", "${{ runner.temp }}/pstack-verifier/video"]);
  const baseDrive = judge.steps.findIndex((step) => String(step.run ?? "").includes("candidate-base"));
  const before = judge.steps.findIndex((step) => step.id === "before-video");
  const decide = judge.steps.findIndex((step) => String(step.run ?? "").trim().endsWith("pstack-verifier.mjs judge"));
  assert.equal(baseDrive >= 0 && before > baseDrive && decide > before, true);
  assert.equal(judge.steps[before].if, "steps.base-plan.outputs.needed == 'true'");
  assert.deepEqual([judge.steps[before].with.name, judge.steps[before].with["if-no-files-found"], judge.steps[before].with.path], ["pstack-video-before-${{ github.run_id }}-${{ github.run_attempt }}", "ignore", "${{ runner.temp }}/pstack-verifier-base/video"]);
  assert.deepEqual([judge.steps[decide].env.BEFORE_VIDEO, judge.steps[decide].env.AFTER_VIDEO], ["${{ needs.drive-base.outputs.video || steps.before-video.outputs.artifact-url }}", "${{ needs.drive.outputs.video }}"]);
});
