const assert = require("node:assert/strict");
const test = require("node:test");
const load = () => import("../scripts/pstack-verifier.mjs");
const FENCE = "<<<fence>>>";
const PRIMARY = "Judge whether the changed user path worked. Reply with one JSON object and nothing else.";
const evidence = { steps: [], expects: [], navigations: [], offOrigin: [] };
const step = { actions: [{ op: "goto", path: "/project?id={id}" }], expect: [{ path: "/project?id={id}" }], reason: "" };
const claim = { title: "HTPR-1 [BUGFIX] Phone button", body: "Fix the phone button", diff: "+ button", boardPath: "/project?id={id}", taskPath: "/detail/project-{id}/1" };
const judge = (fields) => load().then(({ buildPrompt }) => buildPrompt({ kind: "judge", ...claim, plan: step, evidence, ...fields }, FENCE));

test("area journeys judge side-area health and never fail for skipping the PR's changed control", async () => {
  const prompt = await judge({ journey: "area:boards-and-views", viewport: "desktop" });
  assert.match(prompt, /unchanged side-area regression check \(area:boards-and-views, desktop viewport\), not the check of the PR's primary change/);
  assert.match(prompt, /Judge only whether the side-area page and the plan steps worked cleanly, with no breakage, errors or regressions\./);
  assert.match(prompt, /Do not fail it for not exercising the PR's changed control or feature\./);
  assert.doesNotMatch(prompt, /Judge whether the changed user path worked/);
});

test("area journeys keep side-area scope even when the plan is split by viewport", async () => {
  const prompt = await judge({ journey: "area:settings", viewport: "phone", splitViewport: true });
  assert.match(prompt, /side-area regression check \(area:settings, phone viewport\)/);
  assert.doesNotMatch(prompt, /split byViewport plan/);
});

test("split primary journeys name the active viewport and say the other runs separately", async () => {
  const prompt = await judge({ journey: "change:primary", viewport: "desktop", splitViewport: true });
  assert.ok(prompt.startsWith("Judge whether the changed user path worked. This is only the desktop viewport of a split byViewport plan; the other viewport runs separately."));
  assert.match(prompt, /judge whether this desktop viewport's plan ran cleanly with no breakage or regression, and do not fail it for omitting controls that only exist on the other viewport\./);
});

test("plain primary journeys keep the strict changed-path rule", async () => {
  for (const fields of [{ journey: "change:primary", viewport: "desktop" }, { journey: "change:primary" }, {}]) {
    const prompt = await judge(fields);
    assert.ok(prompt.startsWith(PRIMARY));
    assert.doesNotMatch(prompt, /side-area|split byViewport|other viewport/);
  }
});

test("judgePrompt keeps the split flag and journey after selecting one viewport", async () => {
  const { judgePrompt } = await load();
  const split = { journey: "change:primary", byViewport: { desktop: step, phone: { ...step, actions: [{ op: "click", text: "Menu" }] } } };
  const plan = { claim };
  const desktop = judgePrompt(plan, split, evidence, "/nonexistent-work", "desktop", 0);
  assert.match(desktop.prompt, /only the desktop viewport of a split byViewport plan/);
  assert.doesNotMatch(desktop.prompt, /"text":"Menu"/);
  assert.deepEqual(desktop.options.images, []);
  const phone = judgePrompt(plan, split, evidence, "/nonexistent-work", "phone", 0);
  assert.match(phone.prompt, /only the phone viewport of a split byViewport plan/);
  assert.match(phone.prompt, /"text":"Menu"/);
  const area = judgePrompt(plan, { journey: "area:boards-and-views", ...step }, evidence, "/nonexistent-work", "desktop", 1);
  assert.match(area.prompt, /side-area regression check \(area:boards-and-views, desktop viewport\)/);
  const plain = judgePrompt(plan, { journey: "change:primary", ...step }, evidence, "/nonexistent-work", "desktop", 0);
  assert.ok(plain.prompt.startsWith(PRIMARY));
});
