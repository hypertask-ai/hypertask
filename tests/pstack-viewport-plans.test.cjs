const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");

const load = () => import("../scripts/pstack-verifier.mjs");
const binding = { sha: "a".repeat(40), run: "9", attempt: "1" };
const controls = { desktop: "Auto", phone: "Choose AI model. Current: Auto" };
const lists = (text) => ({ actions: [{ op: "goto", path: "/chat" }, { op: "click", text }], expect: [{ text: "Models" }] });
const input = () => ({ byViewport: Object.fromEntries(Object.entries(controls).map(([viewport, text]) => [viewport, lists(text)])), reason: "Open the existing model picker" });
const artifact = (parsed, journey = "change:primary") => ({
  ...binding, ...parsed, authorFamilies: ["codex"], verifierModel: "deepseek/deepseek-v4.1-flash",
  baseSha: "b".repeat(40), tree: "c".repeat(40), patchId: "d".repeat(40), diffSha256: "e".repeat(64),
  viewports: ["desktop", "phone"], journeys: [{ ...parsed, journey }],
});
const evidence = (plan, viewport, ok = true) => ({
  journey: plan.journeys[0].journey, viewport,
  steps: plan.byViewport[viewport].actions.map((action) => ({ action, ok })),
  expects: plan.byViewport[viewport].expect.map((expect) => ({ expect, ok: true })),
  navigations: [{ url: "http://localhost/chat", status: 200 }], offOrigin: [],
});

test("viewport schema rejects missing, unknown, unsupported, mixed and empty plans", async () => {
  const { parsePlan, readPlan } = await load();
  const invalid = [
    { byViewport: null },
    { byViewport: { desktop: lists("Auto") } },
    { byViewport: { ...input().byViewport, tablet: lists("Auto") } },
    { byViewport: { desktop: lists("Auto"), phone: { actions: [] , expect: [] } } },
    { byViewport: { desktop: lists("Auto"), phone: { actions: [{ op: "reload" }], expect: [] } } },
    { byViewport: { desktop: lists("Auto"), phone: { actions: lists("Auto").actions } } },
    { ...input(), actions: [] },
  ];
  for (const value of invalid) assert.throws(() => parsePlan(JSON.stringify(value)));
  const plan = artifact(parsePlan(JSON.stringify(input())));
  assert.deepEqual(readPlan(JSON.stringify(plan), binding), plan);
  assert.throws(() => readPlan({ ...plan, sha: "f".repeat(40) }, binding));
  assert.throws(() => readPlan({ ...plan, viewports: ["desktop"] }, binding));
});

test("each viewport dispatches its exact control and binds its own evidence", async () => {
  const { parsePlan, runJourneys, judgeJourneys } = await load();
  const plan = artifact(parsePlan(JSON.stringify(input())));
  const journeys = [];
  const shotsRoot = path.join(__dirname, "..", ".viewport-plan-test-shots");
  for (const viewport of plan.viewports) {
    const driven = await runJourneys({
      page: {}, plan, viewport, shotsRoot, base: "http://localhost",
      run: async ({ plan: selected }) => {
        assert.equal(selected.actions[1].text, controls[viewport]);
        return evidence(plan, viewport);
      },
      nextNavigations: () => [{ url: "http://localhost/chat", status: 200 }],
    });
    journeys.push(...driven.journeys);
  }
  assert.deepEqual(journeys.map((run) => run.viewport), ["desktop", "phone"]);
  const asked = [];
  const judge = (runs) => judgeJourneys({
    plan, evidence: { ...binding, journeys: runs }, picked: { model: plan.verifierModel }, work: "",
    ask: async (prompt) => { asked.push(prompt); return { verdict: "PASS", notes: "opened" }; },
  });
  assert.equal((await judge(journeys)).verdict, "PASS");
  assert.match(asked[1], /Choose AI model\. Current: Auto/);
  const swapped = journeys.map((run) => ({ ...run, viewport: run.viewport === "phone" ? "desktop" : "phone" }));
  assert.notEqual((await judge(swapped)).verdict, "PASS");
  require("node:fs").rmSync(shotsRoot, { recursive: true, force: true });
});

test("shared plans retain the same actions and expectations on both viewports", async () => {
  const { parsePlan, forViewport } = await load();
  const shared = { ...lists("Auto"), reason: "same control" };
  const parsed = parsePlan(JSON.stringify(shared));
  for (const viewport of ["desktop", "phone"]) assert.deepEqual(forViewport(parsed, viewport), shared);
});

test("planning, grounding and base selection retain both viewport lists and bindings", async () => {
  const { parsePlan, planFromRequest, baseRedrivePlan, readPlan, missedSurfaces } = await load();
  const parsed = parsePlan(JSON.stringify(input()));
  const request = { ...binding, authors: ["codex"], title: "HTPR-9820 [IMPROVE] Check model picker", body: "", diff: "", files: ["src/app/chat/page.tsx"], baseSha: "b".repeat(40), tree: "c".repeat(40), patchId: "d".repeat(40), diffSha256: "e".repeat(64) };
  const plan = await planFromRequest(request, {
    binding, pages: [], sources: ["src/app/chat/page.tsx"], readSource: () => "export default function Chat() {}",
    ground: { corpus: "Auto Choose AI model. Current: Auto Models", routes: ["src/app/chat/page.tsx"] },
    ask: async (prompt, options, read) => read(JSON.stringify(input())),
  });
  assert.equal(plan.unevaluated, "");
  assert.deepEqual(plan.journeys[0].byViewport, parsed.byViewport);
  assert.deepEqual(readPlan(JSON.stringify(plan), binding).byViewport, parsed.byViewport);
  assert.deepEqual(missedSurfaces({ ...parsed, byViewport: { ...parsed.byViewport, phone: lists("Auto") } }, [{ route: "/chat" }]), []);
  const area = artifact(parsed, "area:ai-chat");
  const base = baseRedrivePlan(area, { journeys: [evidence(area, "desktop"), evidence(area, "phone", false)] });
  assert.deepEqual(base.viewports, ["phone"]);
  assert.deepEqual(readPlan(JSON.stringify(base), binding).journeys[0].byViewport, parsed.byViewport);
  for (const key of ["sha", "baseSha", "tree", "patchId", "diffSha256"]) assert.equal(base[key], area[key]);
});

test("an empty viewport changed-path plan cannot hide behind side coverage", async () => {
  const { planJourneys } = await load();
  let asked = 0;
  const result = await planJourneys({
    request: { files: ["src/app/chat/page.tsx"], body: "" },
    pages: [{ name: "ai-chat", text: "Chat uses `src/app/chat/page.tsx`." }],
    ask: async (prompt, options, read) => {
      asked++;
      const answer = input();
      if (asked > 1) answer.byViewport.phone.actions = [];
      return read(JSON.stringify(answer));
    },
  });
  assert.equal(asked, 2);
  assert.deepEqual(result.items, []);
  assert.match(result.unevaluated, /viewport plan requires actions and expect lists/);
});

test("grounding accepts entered values from both viewport lists without a retry", async () => {
  const { planFromRequest } = await load();
  const answer = input();
  for (const [viewport, variant] of Object.entries(answer.byViewport)) {
    const value = `${viewport} entered title`;
    variant.actions.push({ op: "fill", label: "Title", value });
    variant.expect = [{ text: value }];
  }
  let asked = 0;
  const plan = await planFromRequest({
    ...binding, authors: ["codex"], title: "HTPR-9820 [IMPROVE] Check entered titles", body: "", diff: "", files: ["src/app/chat/page.tsx"],
  }, {
    binding, pages: [], sources: ["src/app/chat/page.tsx"], readSource: () => "export default function Chat() {}",
    ground: { corpus: "Auto Choose AI model. Current: Auto Title", routes: ["src/app/chat/page.tsx"] },
    ask: async (prompt, options, read) => { asked++; return read(JSON.stringify(answer)); },
  });
  assert.equal(asked, 1);
  assert.equal(plan.unevaluated, "");
  assert.deepEqual(plan.byViewport, answer.byViewport);
});

const judgeFence = "<<<fence>>>";
const judgePrimary = "Judge whether the changed user path worked. Reply with one JSON object and nothing else.";
const judgeEvidence = { steps: [], expects: [], navigations: [], offOrigin: [] };
const judgeStep = { actions: [{ op: "goto", path: "/project?id={id}" }], expect: [{ path: "/project?id={id}" }], reason: "" };
const judgeClaim = { title: "HTPR-1 [BUGFIX] Phone button", body: "Fix the phone button", diff: "+ button", boardPath: "/project?id={id}", taskPath: "/detail/project-{id}/1" };
const buildJudge = (fields) => load().then(({ buildPrompt }) => buildPrompt({ kind: "judge", ...judgeClaim, plan: judgeStep, evidence: judgeEvidence, ...fields }, judgeFence));

test("area journeys judge side-area health and never fail for skipping the PR's changed control", async () => {
  const prompt = await buildJudge({ journey: "area:boards-and-views", viewport: "desktop" });
  assert.match(prompt, /unchanged side-area regression check \(area:boards-and-views, desktop viewport\), not the check of the PR's primary change/);
  assert.match(prompt, /Judge only whether the side-area page and the plan steps worked cleanly, with no breakage, errors or regressions\./);
  assert.match(prompt, /Do not fail it for not exercising the PR's changed control or feature\./);
  assert.doesNotMatch(prompt, /Judge whether the changed user path worked/);
});

test("area journeys keep side-area scope even when the plan is split by viewport", async () => {
  const prompt = await buildJudge({ journey: "area:settings", viewport: "phone", splitViewport: true });
  assert.match(prompt, /side-area regression check \(area:settings, phone viewport\)/);
  assert.doesNotMatch(prompt, /split byViewport plan/);
});

test("split primary journeys name the active viewport and say the other runs separately", async () => {
  const prompt = await buildJudge({ journey: "change:primary", viewport: "desktop", splitViewport: true });
  assert.ok(prompt.startsWith("Judge whether the changed user path worked. This is only the desktop viewport of a split byViewport plan; the other viewport runs separately."));
  assert.match(prompt, /judge whether this desktop viewport's plan ran cleanly with no breakage or regression, and do not fail it for omitting controls that only exist on the other viewport\./);
});

test("plain primary journeys keep the strict changed-path rule", async () => {
  for (const fields of [{ journey: "change:primary", viewport: "desktop" }, { journey: "change:primary" }, {}]) {
    const prompt = await buildJudge(fields);
    assert.ok(prompt.startsWith(judgePrimary));
    assert.doesNotMatch(prompt, /side-area|split byViewport|other viewport/);
  }
});

test("judgePrompt keeps the split flag and journey after selecting one viewport", async () => {
  const { judgePrompt } = await load();
  const split = { journey: "change:primary", byViewport: { desktop: judgeStep, phone: { ...judgeStep, actions: [{ op: "click", text: "Menu" }] } } };
  const plan = { claim: judgeClaim };
  const desktop = judgePrompt(plan, split, judgeEvidence, "/nonexistent-work", "desktop", 0);
  assert.match(desktop.prompt, /only the desktop viewport of a split byViewport plan/);
  assert.doesNotMatch(desktop.prompt, /"text":"Menu"/);
  assert.deepEqual(desktop.options.images, []);
  const phone = judgePrompt(plan, split, judgeEvidence, "/nonexistent-work", "phone", 0);
  assert.match(phone.prompt, /only the phone viewport of a split byViewport plan/);
  assert.match(phone.prompt, /"text":"Menu"/);
  const area = judgePrompt(plan, { journey: "area:boards-and-views", ...judgeStep }, judgeEvidence, "/nonexistent-work", "desktop", 1);
  assert.match(area.prompt, /side-area regression check \(area:boards-and-views, desktop viewport\)/);
  const plain = judgePrompt(plan, { journey: "change:primary", ...judgeStep }, judgeEvidence, "/nonexistent-work", "desktop", 0);
  assert.ok(plain.prompt.startsWith(judgePrimary));
});
