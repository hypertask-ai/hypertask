const assert = require("node:assert/strict");
const test = require("node:test");
const { decideHeadOnly } = require("../scripts/lib/pstack-compare.cjs");
const { headlessChange } = require("../scripts/lib/pstack-journeys.cjs");

const load = () => import("../scripts/pstack-verifier.mjs");
const binding = { sha: "a".repeat(40), run: "9", attempt: "1" };
const BOARD = "/project?id={id}", TASK = "/detail/project-{id}/1";
const ARCHIVED_CREATE = { op: "api", method: "POST", path: "/api/mcp/tasks", body: { projectId: "{archived}", title: "Smoke" }, expectStatus: 400, expectText: "archived" };
const LIVE_CREATE = { op: "api", method: "POST", path: "/api/mcp/tasks", body: { projectId: "{id}", title: "Smoke" }, expectStatus: 200, expectText: "Smoke" };
const step = (action, ok) => ({ action, ok, error: ok ? "" : "status 500" });
const apiRun = (oks, extra = {}) => ({
  apiOnly: true,
  steps: oks.map((ok, index) => step(index === 0 ? ARCHIVED_CREATE : LIVE_CREATE, ok)),
  expects: [],
  navigations: [],
  offOrigin: [],
  ...extra,
});
const repro = (head, base, extra = {}) => ({ journey: "change:repro", head, base, ...extra });
const decide = (journeys) => decideHeadOnly({ journeys, bugfix: true });

test("a fix that turns its target step green while a later step fails on both runs could not be evaluated", () => {
  const verdict = decide([repro(apiRun([true, false, false]), apiRun([false, false, false]))]);
  assert.equal(verdict.verdict, "UNEVALUATED");
  assert.match(verdict.notes, /change:repro: the fix turns step 1 green, but step 2 fails with and without the change, so it could not be evaluated/);
});

test("a later expect that fails on both runs is judged the same way as a later step", () => {
  const head = apiRun([true], { expects: [{ expect: { text: "Smoke" }, ok: false }] });
  const base = apiRun([false], { expects: [{ expect: { text: "Smoke" }, ok: false }] });
  assert.equal(decide([repro(head, base)]).verdict, "UNEVALUATED");
});

test("a step that fails only with the change still fails the fix", () => {
  const verdict = decide([repro(apiRun([true, false]), apiRun([false, true]))]);
  assert.equal(verdict.verdict, "FAIL");
  assert.match(verdict.notes, /change:repro: step 2 fails only with the change/);
});

test("a fix that turns no step green fails even when the failure is shared", () => {
  const verdict = decide([repro(apiRun([false, true]), apiRun([false, true]))]);
  assert.equal(verdict.verdict, "FAIL");
  assert.match(verdict.notes, /change:repro: failed at step 1/);
});

test("a failed fix with no usable run without the change still fails", () => {
  for (const base of [null, { preview: "down" }, apiRun([false])]) {
    const verdict = decide([repro(apiRun([true, false]), base)]);
    assert.equal(verdict.verdict, "FAIL", JSON.stringify(base));
    assert.match(verdict.notes, /change:repro: failed at step 2/);
  }
});

test("stray traffic only with the change keeps the fix failing", () => {
  const head = apiRun([true, false], { offOrigin: ["https://elsewhere.example"] });
  assert.equal(decide([repro(head, apiRun([false, false]))]).verdict, "FAIL");
});

test("a shared later failure does not excuse a failing side area", () => {
  const area = { journey: "area:inbox", head: apiRun([false]) };
  const verdict = decide([repro(apiRun([true, false]), apiRun([false, false])), area]);
  assert.equal(verdict.verdict, "FAIL");
  assert.match(verdict.notes, /area:inbox: failed at step 1/);
});

test("the archived board fix planned as API steps passes its check", () => {
  assert.equal(decide([repro(apiRun([true, true]), null)]).verdict, "PASS");
});

test("judgeJourneys reads the run without the change for the bug fix journey", async () => {
  const { judgeJourneys } = await load();
  const plan = { ...binding, actions: [], expect: [], authorFamilies: ["deepseek"], verifierModel: "m", bugfix: true, journeys: [{ journey: "change:repro", actions: [ARCHIVED_CREATE, LIVE_CREATE], expect: [] }] };
  const run = (oks) => ({ journey: "change:repro", ...apiRun(oks) });
  const ask = () => { throw new Error("a failed run is not sent to the judge"); };
  const judged = await judgeJourneys({ plan, evidence: { ...binding, journeys: [run([true, false])] }, baseEvidence: { ...binding, journeys: [run([false, false])] }, picked: { model: "m" }, ask, work: "" });
  assert.equal(judged.verdict, "UNEVALUATED");
  const broken = await judgeJourneys({ plan, evidence: { ...binding, journeys: [run([true, false])] }, baseEvidence: { ...binding, journeys: [run([false, true])] }, picked: { model: "m" }, ask, work: "" });
  assert.equal(broken.verdict, "FAIL");
});

test("a failed bug fix journey is driven again without the change and does not take an area slot", async () => {
  const { BASE_REDRIVE_LIMIT, baseRedrivePlan, readPlan } = await load();
  const item = (journey) => ({ journey, actions: [{ op: "goto", path: "/inbox" }], expect: [] });
  const run = (journey, ok, viewport) => ({ journey, viewport, steps: [{ action: { op: "goto", path: "/inbox" }, ok }], expects: [], navigations: [{ url: "http://127.0.0.1:3000/inbox", status: 200 }] });
  const areas = Array.from({ length: BASE_REDRIVE_LIMIT + 1 }, (_, index) => `area:fail-${index + 1}`);
  const plan = { ...binding, actions: [], expect: [], authorFamilies: ["deepseek"], verifierModel: "m", bugfix: true, viewports: ["desktop", "phone"], journeys: [item("change:repro"), ...areas.map(item)] };
  const evidence = { ...binding, journeys: ["change:repro", ...areas].flatMap((journey) => [run(journey, false, "desktop"), run(journey, true, "phone")]) };
  const basePlan = baseRedrivePlan(plan, evidence);
  assert.deepEqual(basePlan.journeys.map((each) => each.journey), ["change:repro", ...areas.slice(0, BASE_REDRIVE_LIMIT)]);
  assert.deepEqual(basePlan.journeys[0].viewports, ["desktop"]);
  const passing = { ...binding, journeys: [run("change:repro", true, "desktop"), run("change:repro", true, "phone")] };
  assert.equal(baseRedrivePlan({ ...plan, journeys: [item("change:repro")] }, passing), null);
  assert.equal(baseRedrivePlan({ ...plan, bugfix: false, journeys: [item("change:primary")] }, { ...binding, journeys: [run("change:primary", false, "desktop")] }), null);
  const split = { ...item("change:repro"), byViewport: { desktop: { actions: [{ op: "goto", path: "/inbox" }], expect: [] }, phone: { actions: [{ op: "goto", path: "/chat" }], expect: [] } } };
  const splitPlan = baseRedrivePlan({ ...plan, journeys: [split] }, evidence);
  assert.deepEqual(splitPlan.viewports, ["desktop", "phone"]);
  assert.deepEqual(splitPlan.journeys[0].viewports, ["desktop"]);
  assert.equal(readPlan(JSON.stringify(splitPlan), binding).journeys.length, 1);
});

test("only a change that reaches nothing but API routes counts as having no screen", () => {
  const handler = { file: "src/pages/api/tasks/create.ts", via: ["src/utils/controllers/tasks/createTaskCore.ts", "src/pages/api/tasks/create.ts"] };
  const files = ["src/utils/controllers/tasks/createTaskCore.ts"];
  assert.equal(headlessChange({ files, reach: [handler, { file: "src/app/mcp/route.ts" }] }), true);
  assert.equal(headlessChange({ files, reach: [] }), false);
  assert.equal(headlessChange({ files, reach: [handler, { file: "src/app/chat/page.tsx", route: "/chat" }] }), false);
  assert.equal(headlessChange({ files, reach: [handler, { file: "src/pages/project.tsx" }] }), false);
  assert.equal(headlessChange({ files: [...files, "src/components/Board/Card.tsx"], reach: [handler] }), false);
});

const ARCHIVED_FILES = ["src/lib/mcp/tasks/services.ts", "src/utils/controllers/tasks/createTaskCore.ts"];
const archivedSources = [...ARCHIVED_FILES, "src/app/api/mcp/tasks/route.ts", "src/pages/api/tasks/create.ts"];
const archivedRead = (file) => ({
  "src/app/api/mcp/tasks/route.ts": 'import { createTask } from "@/lib/mcp/tasks/services";\nexport async function POST() {}',
  "src/pages/api/tasks/create.ts": 'import create from "@/utils/controllers/tasks/createTaskCore";\nif (req.method === "POST") create();',
}[file] ?? "");
const planRequest = (title, files) => ({ ...binding, authors: ["codex"], baseSha: "b".repeat(40), title, body: "Author-Model: codex", diff: "", files, filesTruncated: false, boardPath: BOARD, taskPath: TASK });
const API_ONLY = /This change reaches no screen, only API routes\. Plan only api actions/;

test("a bug fix with no screen is planned from an API-only example", async () => {
  const { planFromRequest } = await load();
  const prompts = [];
  await planFromRequest(planRequest("HTPR-9399 [BUGFIX] Refuse archived boards on app create", ARCHIVED_FILES), {
    binding, pages: [], sources: archivedSources, readSource: archivedRead, ground: {},
    ask(prompt) { prompts.push(prompt); return { actions: [ARCHIVED_CREATE], expect: [], reason: "" }; },
  });
  assert.match(prompts[0], API_ONLY);
  assert.doesNotMatch(prompts[0], /"op":"click"|"op":"goto"|"op":"fill"/);
});

test("a screen fix still gets the screen example", async () => {
  const { planFromRequest } = await load();
  const welcome = "src/components/AI_CHAT/WelcomeScreen.tsx";
  const prompts = [];
  await planFromRequest(planRequest("HTPR-9031 [BUGFIX] Ticket chat starters", [welcome]), {
    binding, pages: [], sources: [welcome, "src/app/chat/page.tsx"], ground: {},
    readSource: (file) => (file === "src/app/chat/page.tsx" ? 'import Welcome from "@/components/AI_CHAT/WelcomeScreen";' : ""),
    ask(prompt) { prompts.push(prompt); return { actions: [{ op: "goto", path: "/chat" }, { op: "click", text: "Ask" }], expect: [{ path: "/chat" }], reason: "" }; },
  });
  assert.doesNotMatch(prompts[0], API_ONLY);
  assert.match(prompts[0], /"op":"click","text":"Add field"/);
});
