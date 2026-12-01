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

const urlBase = "http://127.0.0.1:3100";
const urlAgent = "0b8f6f2e-1f3f-4a4e-9a1e-2c3d4e5f6a7b";
const landedPage = (href) => {
  const page = { url: () => href, async evaluate() { return ""; }, async screenshot() {} };
  page.waitForURL = async (match, options) => {
    assert.ok(Number(options?.timeout) > 0, "the url wait has no timeout");
    if (!match(new URL(page.url()))) throw new Error("timeout");
  };
  return page;
};
const urlExpect = async (expected, landed) => {
  const { runPlan } = await loadVerifier();
  const run = await runPlan({ page: landedPage(`${urlBase}${landed}`), plan: { actions: [{ op: "shot", name: "landed" }], expect: [{ path: expected }] }, base: urlBase, projectId: "7", agentId: urlAgent, shotsDir: "/tmp", navigations: [] });
  return run.expects[0];
};
const board = (extra = "") => `/project?id={id}&agentSidebar=1&sidebarAgent={agent}${extra}`;

test("a view the app adds to /project is not a destination change", async () => {
  for (const landed of [
    `/project?id=7&agentSidebar=1&sidebarAgent=${urlAgent}&view=default`,
    `/project?view=default&id=7&agentSidebar=1&sidebarAgent=${urlAgent}`,
    `/project?id=7&agentSidebar=1&sidebarAgent=${urlAgent}`,
  ]) {
    const expect = await urlExpect(board(), landed);
    assert.equal(expect.ok, true, `${landed}: ${expect.error}`);
  }
});

test("query key order is not a destination change and duplicates keep their count", async () => {
  for (const [expected, landed] of [
    [board(), `/project?sidebarAgent=${urlAgent}&agentSidebar=1&id=7&view=default`],
    [board("&view=default"), `/project?view=default&id=7&agentSidebar=1&sidebarAgent=${urlAgent}`],
    ["/inbox?tag=a&tag=b", "/inbox?tag=b&tag=a"],
    ["/project?id={id}&id=7", "/project?view=default&id=7&id=7"],
  ]) {
    const expect = await urlExpect(expected, landed);
    assert.equal(expect.ok, true, `${expected} against ${landed}: ${expect.error}`);
  }
});

test("every other destination detail still has to match exactly", async () => {
  for (const [expected, landed] of [
    [board(), "/project?id=8&agentSidebar=1&sidebarAgent=" + urlAgent + "&view=default"],
    [board(), "/project?agentSidebar=1&sidebarAgent=" + urlAgent + "&view=default"],
    [board(), "/project?id=7&sidebarAgent=ffffffff-ffff-4fff-8fff-ffffffffffff&view=default"],
    [board(), "/project?id=7&agentSidebar=1&view=default"],
    [board(), "/project?id=7&agentSidebar=1&sidebarAgent=" + urlAgent + "&view=default&view=default"],
    ["/project?id={id}", "/project?id=7&view=default&tab=notes"],
    ["/project?id={id}", "/project?id=7&id=7&view=default"],
    ["/project?id={id}&view=board", "/project?id=7&view=default"],
    ["/inbox", "/inbox?view=default"],
  ]) {
    const expect = await urlExpect(expected, landed);
    assert.equal(expect.error, "url did not match", `${expected} accepted ${landed}`);
    assert.equal(expect.ok, false);
  }
});

test("a url expectation still only points at this app", async () => {
  const expect = await urlExpect("https://evil.test/project?id=7", "/project?id=7&view=default");
  assert.equal(expect.ok, false);
  assert.equal(expect.error, "path is not on this app");
});

test("an exact destination without an added view still passes", async () => {
  for (const [expected, landed] of [
    ["/inbox?filter=mine", "/inbox?filter=mine"],
    ["/project?id={id}&view=default", "/project?id=7&view=default"],
    ["/project?id={id}", "/project?id=7"],
    ["/project?id={id}", "/project?id=7&view=default#notes"],
  ]) {
    const expect = await urlExpect(expected, landed);
    assert.equal(expect.ok, true, `${expected} against ${landed}: ${expect.error}`);
  }
});
