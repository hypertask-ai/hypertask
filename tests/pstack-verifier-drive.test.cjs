const assert = require("node:assert/strict");
const { existsSync, mkdtempSync, rmSync } = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { chromium } = require("playwright");

const browserSkip = !existsSync(chromium.executablePath()) && "Playwright browser not installed";
const load = () => import("../scripts/pstack-verifier-eval.mjs");
const loadVerifier = () => import("../scripts/pstack-verifier.mjs");

test("the drive reaches every planned journey at desktop width and at phone width", { skip: browserSkip }, async () => {
  const { DRIVEN_CASE, FIELD_ON_EVERY_SIZE_HTML, driveEvalEvidence } = await load();
  const evidence = await driveEvalEvidence({ item: DRIVEN_CASE, html: FIELD_ON_EVERY_SIZE_HTML });
  assert.deepEqual(evidence.journeys.map((run) => run.viewport), ["desktop", "phone"]);
  for (const run of evidence.journeys) {
    assert.equal(run.journey, "change:primary");
    assert.ok(run.steps.every((step) => step.ok), `${run.viewport} step failed: ${JSON.stringify(run.steps)}`);
    assert.ok(run.expects.every((expect) => expect.ok), `${run.viewport} expect failed`);
  }
});

test("the planted phone only bug fails through the real drive, not through the model", { skip: browserSkip }, async () => {
  const { judgeDrivenCase } = await load();
  const result = await judgeDrivenCase({ ask: async () => ({ verdict: "PASS", notes: "The saved field is visible." }) });
  assert.equal(result.verdict, "FAIL");
  assert.equal(result.ok, true);
  assert.match(result.notes, /change:primary \[phone\]: failed at step \d+/);
  assert.doesNotMatch(result.notes, /change:primary \[desktop\]:/);
  const desktop = result.evidence.journeys.find((run) => run.viewport === "desktop");
  const phone = result.evidence.journeys.find((run) => run.viewport === "phone");
  assert.ok(desktop.expects.every((expect) => expect.ok));
  assert.ok(phone.expects.some((expect) => !expect.ok));
});

test("the phone lane starts while the desktop lane is still loading", { skip: browserSkip }, async () => {
  const [evalModule, { drivePlan }] = await Promise.all([load(), loadVerifier()]);
  const seen = { waiting: 0, peak: 0, overlapped: false };
  let release = () => {};
  const gate = new Promise((done) => { release = done; });
  const server = createServer(async (request, response) => {
    if (request.url !== "/") {
      response.writeHead(404);
      response.end();
      return;
    }
    seen.waiting += 1;
    seen.peak = Math.max(seen.peak, seen.waiting);
    if (seen.waiting >= 2) {
      seen.overlapped = true;
      release();
    }
    await gate;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(evalModule.FIELD_ON_EVERY_SIZE_HTML);
    seen.waiting -= 1;
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const safety = setTimeout(release, 5000);
  const work = mkdtempSync(path.join(tmpdir(), "pstack-lanes-"));
  const browser = await chromium.launch({ headless: true });
  try {
    const plan = evalModule.drivenPlan();
    const run = await drivePlan({ browser, projectId: "1", plan, base: `http://127.0.0.1:${server.address().port}`, shotsRoot: path.join(work, "shots") });
    assert.equal(seen.overlapped, true, "the phone lane did not ask for the page while the desktop lane was loading");
    assert.equal(seen.peak, 2);
    assert.deepEqual(run.journeys.map((item) => item.viewport), ["desktop", "phone"]);
    assert.ok(run.journeys.every((item) => item.expects.every((expect) => expect.ok)));
  } finally {
    clearTimeout(safety);
    await browser.close();
    await new Promise((done) => server.close(done));
    rmSync(work, { recursive: true, force: true });
  }
});

test("viewport plans open the existing Auto and phone Gauge controls", { skip: browserSkip }, async () => {
  const { parsePlan, drivePlan } = await loadVerifier();
  const html = `<meta name="viewport" content="width=device-width, initial-scale=1"><style>@media(min-width:600px){#phone{display:none}}@media(max-width:599px){#desktop{display:none}}</style>
    <button id="desktop" onclick="document.querySelector('output').textContent='Desktop models'">Auto</button>
    <button id="phone" aria-label="Choose AI model. Current: Auto" onclick="document.querySelector('output').textContent='Phone models'">◴</button><output></output>`;
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(html);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const work = mkdtempSync(path.join(tmpdir(), "pstack-viewport-controls-"));
  const browser = await chromium.launch({ headless: true });
  try {
    const lists = (text, expected) => ({ actions: [{ op: "goto", path: "/chat" }, { op: "click", text }], expect: [{ text: expected }] });
    const parsed = parsePlan(JSON.stringify({ byViewport: {
      desktop: lists("Auto", "Desktop models"), phone: lists("Choose AI model. Current: Auto", "Phone models"),
    } }));
    const plan = { ...parsed, viewports: ["desktop", "phone"], journeys: [{ ...parsed, journey: "change:primary" }] };
    const result = await drivePlan({ browser, projectId: "1", plan, base: `http://127.0.0.1:${server.address().port}`, shotsRoot: path.join(work, "shots") });
    assert.deepEqual(result.journeys.map((run) => run.viewport), ["desktop", "phone"]);
    for (const run of result.journeys) {
      assert.ok(run.steps.every((step) => step.ok), JSON.stringify(run.steps));
      assert.ok(run.expects.every((expect) => expect.ok), JSON.stringify(run.expects));
      assert.equal(run.steps[1].action.text, run.viewport === "phone" ? "Choose AI model. Current: Auto" : "Auto");
    }
  } finally {
    await browser.close();
    await new Promise((done) => server.close(done));
    rmSync(work, { recursive: true, force: true });
  }
});
