const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { existsSync, mkdtempSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { chromium } = require("playwright");

const load = () => import("../scripts/check-verify-steps.mjs");
const browserSkip = !existsSync(chromium.executablePath()) && "Playwright browser not installed";
const TOOL = path.join(__dirname, "..", "scripts", "check-verify-steps.mjs");

const ground = {
  corpus: '<button>Save field</button> <label>Field name</label> <p>Field saved</p> data-testid="save-field"',
  routes: ["src/app/project/page.tsx", "src/app/api/fields/route.ts", "src/pages/api/mcp/tasks/update.ts"],
  screens: [],
};

const good = {
  actions: [
    { op: "goto", path: "/project?id={id}" },
    { op: "fill", label: "Field name", value: "Renewal date" },
    { op: "click", text: "Save field", force: "" },
    { op: "api", method: "GET", path: "/api/fields", body: {}, expectStatus: 200, expectText: "" },
  ],
  expect: [{ text: "Field saved" }, { path: "/project" }],
  reason: "the field list saves",
};

async function check(plan) {
  const { checkSteps } = await load();
  return checkSteps(JSON.stringify(plan), ground);
}

const flagged = (result, pattern) => assert.ok(result.findings.some((text) => pattern.test(text)), `expected ${pattern} in:\n${result.findings.join("\n")}`);

test("good check steps pass with explicit defaults left alone", async () => {
  const result = await check(good);
  assert.deepEqual(result.findings, []);
  assert.equal(result.journeys[0].actions.length, 4);
  const { formatReport } = await load();
  assert.match(formatReport(result), /✓ plan: 0 problems[\s\S]*step 3 click "Save field"[\s\S]*expect 2 path \/project/);
});

test("wrong field names are named, accepted or not", async () => {
  const result = await check({
    actions: [
      { op: "goto", url: "/project?id={id}" },
      { op: "goto", path: "/project?id={id}" },
      { op: "click", selector: "#save" },
      { op: "click", text: "Save field", testid: "save-field" },
      { op: "api", method: "GET", path: "/api/fields", status: 404 },
    ],
    expects: [{ text: "Field saved" }],
  });
  flagged(result, /step 1 goto: path is not on this app in \{"op":"goto","url"/);
  flagged(result, /step 3 click: text is not allowed in \{"op":"click","selector":"#save"\}/);
  flagged(result, /step 4 click: the checker ignores "testid"/);
  flagged(result, /step 5 api: the checker ignores "status"/);
  flagged(result, /ignores the plan field "expects"/);
});

test("disallowed actions, methods and routes are caught", async () => {
  const result = await check({
    actions: [
      { op: "goto", path: "/project?id={id}" },
      { op: "navigate", path: "/project" },
      { op: "api", method: "FETCH", path: "/api/fields" },
      { op: "api", method: "GET", path: "/project" },
      { op: "api", method: "GET", path: "https://evil.example/api/x" },
      { op: "api", method: "GET", path: "/api/nowhere" },
      { op: "press", key: "F5" },
      { op: "shot", name: "Board View" },
    ],
    expect: [],
  });
  flagged(result, /step 2 navigate: action navigate is not allowed/);
  flagged(result, /step 3 api: method is not allowed/);
  flagged(result, /step 4 api: path is not on this app/);
  flagged(result, /step 5 api: path is not on this app/);
  flagged(result, /step 6 api: \/api\/nowhere is not a route in the head source/);
  flagged(result, /step 7 press: key is not allowed/);
  assert.ok(!result.findings.some((text) => /step 8/.test(text)), "a shot name is normalized, not rejected");
});

test("missing setup is caught: unseeded values and failures with no way to force them", async () => {
  const result = await check({
    actions: [
      { op: "goto", path: "/project?id={board}" },
      { op: "api", method: "POST", path: "/api/mcp/tasks/update", body: { task_id: "{ticket}" }, expectStatus: 200 },
      { op: "api", method: "GET", path: "/api/{board}/fields" },
      { op: "api", method: "POST", path: "/api/fields", expectStatus: 403 },
    ],
    expect: [{ text: "Invalid field" }],
  });
  flagged(result, /step 1 goto: \{board\} is not a seeded value/);
  flagged(result, /step 2 api: \{ticket\} is not a seeded value/);
  flagged(result, /step 3 api: path is not on this app/);
  flagged(result, /step 4 api: expects HTTP 403 and names no way to force it \(dropped\)/);
  flagged(result, /expect 1: expects an error and names no way to force it \(dropped\)/);
});

test("weak text matches are caught: names and texts the changed source never shows", async () => {
  const result = await check({
    actions: [
      { op: "goto", path: "/project?id={id}" },
      { op: "click", text: "Submit" },
      { op: "fill", label: "Title", value: "x" },
      { op: "click", text: "S".repeat(81) },
    ],
    expect: [{ text: "Saved!" }, { text: "x" }],
  });
  flagged(result, /step 2 click: "Submit" is not in the head source/);
  flagged(result, /step 3 fill: "Title" is not in the head source/);
  flagged(result, /step 4 click: text length is not allowed/);
  flagged(result, /expect 1: "Saved!" is not in the head source/);
  flagged(result, /expect 2: "x" is not in the head source/);
});

test("invalid expect shapes and plan shapes are caught", async () => {
  const shared = await check({
    actions: [{ op: "goto", path: "/project?id={id}" }, { op: "goto", path: "/detail/project-{id}/1" }],
    expect: [{ contains: "Field saved" }, { text: "Field saved", path: "/project" }, { path: "/project?id={id}" }],
  });
  flagged(shared, /expect 1: expect is not allowed in \{"contains"/);
  flagged(shared, /expect 2: the checker ignores "path"/);
  flagged(shared, /expect path \/project\?id=\{id\} was visited earlier before navigating to \/detail\/project-\{id\}\/1/);
  const strict = await check({ byViewport: { desktop: { actions: good.actions, expect: [{ text: "Field saved", path: "/project" }] }, phone: { actions: good.actions, expect: [] } } });
  flagged(strict, /\[desktop\] expect 1: expect is not allowed/);
  flagged(strict, /the checker rejects the whole plan: expect is not allowed/);
  const both = await check({ ...good, byViewport: { desktop: good, phone: good } });
  flagged(both, /rejects the whole plan: choose shared lists or byViewport/);
  const empty = await check({ actions: [{ op: "wait", ms: 500 }], expect: [] });
  flagged(empty, /rejects the whole plan: action is not allowed: action wait is not allowed/);
  const long = await check({ actions: Array.from({ length: 13 }, () => ({ op: "goto", path: "/project?id={id}" })), expect: [] });
  flagged(long, /step 13 goto: the checker keeps only the first 12 valid entries, so this never runs/);
  const { parsePlan } = await import("../scripts/pstack-verifier.mjs");
  const shifted = { actions: [{ op: "navigate" }, ...Array.from({ length: 11 }, () => ({ op: "goto", path: "/project?id={id}" })), { op: "click", text: "Publish" }], expect: [] };
  const counted = await check(shifted);
  assert.ok(!counted.findings.some((text) => /never runs/.test(text)));
  assert.equal(counted.journeys[0].actions.length, parsePlan(JSON.stringify(shifted)).actions.length);
  flagged(counted, /step 13 click: "Publish" is not in the head source/);
  const { checkSteps } = await load();
  flagged(checkSteps("{ not json", ground), /not valid JSON/);
});

test("the verifier's own plan.json is checked journey by journey", async () => {
  const result = await check({ journeys: [{ journey: "change:primary", actions: good.actions, expect: good.expect }, { journey: "area:fields", actions: [{ op: "click", selector: "x" }], expect: [] }] });
  flagged(result, /area:fields step 1 click: text is not allowed/);
  assert.ok(!result.findings.some((text) => text.startsWith("change:primary")));
});

test("a change plan that opens none of the changed screens is caught", async () => {
  const { checkSteps } = await load();
  const result = checkSteps(JSON.stringify({ actions: [{ op: "goto", path: "/agents" }], expect: [] }), { ...ground, screens: [{ route: "/project", file: "src/app/project/page.tsx" }] });
  flagged(result, /opens none of the screens this change touches; open one of \/project/);
});

const BODY = (section) => `## Why\nA reason.\n\n## How to verify\n${section}\n\nAuthor-Model: anthropic/claude-opus-5-5\n`;

test("PR body steps are read the way the checker reads them", async () => {
  const { checkSteps, formatReport } = await load();
  const result = checkSteps(BODY([
    "1. `GET /api/fields` -> 200, response text `Field saved`.",
    "2. `POST /api/fields`, body `{\"name\": \"x\"}`. Then check the list.",
    "3. `GET /api/nowhere` -> 200.",
    "4. `GET /api/fields?view=all` -> 200, response text `Renewal date`.",
    "5. `GET /api/{board}/fields` -> 200.",
    "6. Do not call `DELETE /api/fields` -> 200.",
  ].join("\n")), ground);
  flagged(result, /API call 2 POST \/api\/fields: the checker skips it: it names no expected status/);
  flagged(result, /GET \/api\/nowhere: not a route in this tree, so the checker drops it/);
  flagged(result, /GET \/api\/fields\?view=all: response text "Renewal date" is not in the changed source, so the checker checks only the status/);
  flagged(result, /API call 5 GET \/api\/\{board\}\/fields: the checker skips it: path is not on this app/);
  assert.ok(result.notes.some((text) => /API call 6 DELETE \/api\/fields: follows a do-not phrase/.test(text)));
  assert.match(formatReport(result), /step 1 GET \/api\/fields -> 200 with "Field saved"/);
});

test("PR bodies without a verify heading or with a cut section are caught", async () => {
  const { checkSteps } = await load();
  flagged(checkSteps("## Why\nNothing to check.\n", ground), /no verify heading \(## How to verify\)/);
  const long = checkSteps(BODY(`${"Open /project?id={id} and look around. ".repeat(40)}\n\`GET /api/fields\` -> 200.`), ground);
  flagged(long, /the verify section is \d+ characters; the checker reads only the first 1200/);
  const late = checkSteps(`${"x".repeat(4100)}\n${BODY("`GET /api/fields` -> 200.")}`, ground);
  flagged(late, /reads only the first 4000 characters of the PR body/);
  const clean = checkSteps(BODY('Open /project?id={id} on desktop and on a phone. The board renders cleanly with no errors.\nexpect: path "/project"'), ground);
  assert.deepEqual(clean.findings, []);
});

async function fixtureServer() {
  const server = createServer((request, response) => {
    if (request.url.startsWith("/api/fields")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"fields":["Renewal date"]}');
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end('<!doctype html><title>Board</title><label>Field name <input></label><button onclick="document.querySelector(\'p\').hidden=false">Save field</button><p hidden>Field saved</p>');
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test("run mode drives the steps against a local app and prints each step's answer", { skip: browserSkip }, async () => {
  const { checkSteps, formatRun, runPassed, runSteps } = await load();
  const plan = { ...good, actions: [...good.actions.slice(0, 3), { op: "api", method: "GET", path: "/api/fields", expectStatus: 200, expectText: "Renewal date" }, { op: "api", method: "GET", path: "/api/fields", expectStatus: 404, force: "none" }] };
  const checked = checkSteps(JSON.stringify(plan), ground);
  const { server, url } = await fixtureServer();
  try {
    const result = await runSteps({ journeys: checked.journeys, url, viewports: ["desktop"], launch: () => chromium.launch({ headless: true }) });
    const printed = formatRun(result);
    assert.match(printed, /^desktop change:primary$/m);
    assert.match(printed, /step 1 goto \/project\?id=\{id\}: ok/);
    assert.match(printed, /step 3 click "Save field": ok/);
    assert.match(printed, /step 4 GET \/api\/fields -> 200 with "Renewal date": ok; answer: .*Renewal date/);
    assert.match(printed, /step 5 GET \/api\/fields -> 404: FAIL api status 200; answer: \{"fields"/);
    assert.match(printed, /expect 1 text "Field saved": ok/);
    assert.match(printed, /expect 2 path \/project: ok/);
    assert.equal(runPassed(result.journeys), false);
  } finally {
    server.close();
  }
});

test("the command line checks a file and exits non-zero on a bad step", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "htpr-9719-"));
  const file = path.join(dir, "plan.json");
  writeFileSync(file, JSON.stringify({ actions: [{ op: "click", selector: "#save" }], expect: [] }));
  const run = spawnSync(process.execPath, [TOOL, file, "--base", "HEAD"], { cwd: path.join(__dirname, ".."), encoding: "utf8" });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stdout, /✗ change:primary step 1 click: text is not allowed/);
  const usage = spawnSync(process.execPath, [TOOL], { encoding: "utf8" });
  assert.equal(usage.status, 2);
  assert.match(usage.stdout, /usage: node scripts\/check-verify-steps\.mjs/);
});
