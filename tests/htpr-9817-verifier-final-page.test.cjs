const assert = require("node:assert/strict");
const test = require("node:test");
const load = () => import("../scripts/pstack-verifier.mjs");
const binding = { sha: "a".repeat(40), run: "9", attempt: "1" };
const SHORTCUTS = "/settings/shortcuts", TASKS = "/my-tasks", BOARD = "/project?id={id}";
const file = "src/app/settings/shortcuts/page.tsx";
const request = { ...binding, authors: ["codex"], title: "HTPR-9817 [IMPROVE] Shortcuts", body: "", diff: "", files: [file], filesTruncated: false, boardPath: BOARD, taskPath: "/detail/project-{id}/1" };
const deps = { binding, pages: [], sources: [file], readSource: () => "", ground: { corpus: "", routes: [] } };
const journey = (paths, expected) => ({ actions: paths.map((path) => ({ op: "goto", path })), expect: [{ path: expected }], reason: "check the final page" });

test("earlier-page expectations use existing route normalization without matching ancestors", async () => {
  const { earlierPageExpectations } = await load();
  for (const path of [SHORTCUTS, BOARD, "/agents/{agent}"]) {
    const bad = journey([path, TASKS], path);
    assert.deepEqual(earlierPageExpectations(bad), [`expect path ${path} was visited earlier before navigating to ${TASKS}; put ${path} last in actions or assert on ${TASKS}`]);
    assert.deepEqual(earlierPageExpectations(journey([TASKS, path], path)), []);
    assert.deepEqual(earlierPageExpectations(journey([path, TASKS, path], path)), []);
  }
  assert.equal(earlierPageExpectations(journey(["/project?id=15#board", TASKS], BOARD)).length, 1);
  assert.equal(earlierPageExpectations(journey(["/agents/123", TASKS], "/agents/{agent}")).length, 1);
  assert.deepEqual(earlierPageExpectations(journey([TASKS, "/project?id=15"], BOARD)), []);
  assert.deepEqual(earlierPageExpectations(journey(["/settings", TASKS], SHORTCUTS)), []);
  assert.deepEqual(earlierPageExpectations({ actions: [], expect: [{ path: SHORTCUTS }] }), []);
});

test("an earlier-page expectation is retried once with actionable feedback", async () => {
  const { planFromRequest } = await load();
  const prompts = [], fixed = journey([TASKS, SHORTCUTS], SHORTCUTS);
  const plan = await planFromRequest(request, { ...deps, ask(prompt) {
    prompts.push(prompt);
    return prompts.length === 1 ? journey([SHORTCUTS, TASKS], SHORTCUTS) : fixed;
  } });
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /expect assertions are checked ONLY ONCE, after the LAST action finishes/);
  assert.match(prompts[0], /EVERY expect entry \(path and text\) must match the FINAL goto destination/);
  assert.match(prompts[1], /Earlier try: expect path \/settings\/shortcuts was visited earlier before navigating to \/my-tasks; put \/settings\/shortcuts last in actions or assert on \/my-tasks/);
  assert.deepEqual(plan.actions, fixed.actions);
  assert.deepEqual(plan.expect, fixed.expect);
  assert.equal(plan.unevaluated, "");
});

test("final-page and click-driven expectations need no retry", async () => {
  const { planFromRequest, earlierPageExpectations } = await load();
  const detail = "/detail/project-{id}/1";
  const clicked = { ...journey([BOARD], detail), actions: [{ op: "goto", path: BOARD }, { op: "click", text: "Open task" }] };
  const multiClicked = { ...clicked, actions: [{ op: "goto", path: TASKS }, ...clicked.actions] };
  for (const answer of [journey([TASKS, SHORTCUTS], SHORTCUTS), journey([TASKS, BOARD], BOARD), clicked, multiClicked]) {
    assert.deepEqual(earlierPageExpectations(answer), []);
    let calls = 0;
    const plan = await planFromRequest({ ...request, files: ["src/lib/tasks/navigation.ts"] }, { ...deps, sources: [], ask() { calls++; return answer; } });
    assert.equal(calls, 1);
    assert.deepEqual(plan.actions, answer.actions);
    assert.deepEqual(plan.expect, answer.expect);
    assert.equal(plan.unevaluated, "");
  }
});

test("query placeholders get retry feedback and a corrected board destination is accepted", async () => {
  const { planFromRequest } = await load();
  const prompts = [];
  const plan = await planFromRequest({ ...request, files: ["src/lib/tasks/navigation.ts"] }, { ...deps, sources: [], ask(prompt) {
    prompts.push(prompt);
    return journey(prompts.length === 1 ? [BOARD, TASKS] : [TASKS, BOARD], BOARD);
  } });
  assert.equal(prompts.length, 2);
  assert.ok(prompts[1].includes(`Earlier try: expect path ${BOARD} was visited earlier before navigating to ${TASKS}`));
  assert.deepEqual(plan.actions, journey([TASKS, BOARD], BOARD).actions);
  assert.equal(plan.unevaluated, "");
});

test("a repeated earlier-page mismatch cannot reach the browser", async () => {
  const { planFromRequest, driveNeeded, askNeeded } = await load();
  let calls = 0;
  const plan = await planFromRequest(request, { ...deps, ask() { calls++; return journey([SHORTCUTS, TASKS], SHORTCUTS); } });
  assert.equal(calls, 2);
  assert.match(plan.unevaluated, /^plan expected an earlier page: expect path \/settings\/shortcuts/);
  assert.equal(driveNeeded(plan), false);
  assert.equal(askNeeded(plan), false);
  assert.deepEqual(plan.journeys, []);
});

test("feature-area journeys also retry with feedback before being kept", async () => {
  const { planJourneys } = await load();
  const prompts = [], fixed = journey([TASKS, SHORTCUTS], SHORTCUTS);
  const plan = await planJourneys({ request, pages: [{ name: "shortcuts", text: `Shortcuts live at ${file}` }], ask(prompt) {
    prompts.push(prompt);
    return prompts.length === 1 ? journey([SHORTCUTS, TASKS], SHORTCUTS) : fixed;
  } });
  assert.equal(prompts.length, 3);
  assert.match(prompts[1], /DATA: FEATURE PAGE/);
  assert.ok(prompts[1].includes(`Earlier try: expect path ${SHORTCUTS} was visited earlier before navigating to ${TASKS}`));
  assert.deepEqual(plan.items.map((item) => item.journey), ["change:primary", "area:shortcuts"]);
  assert.deepEqual(plan.items[1].actions, fixed.actions);
  assert.equal(plan.unevaluated, "");
});
