const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");

const load = () => import("../scripts/pstack-verifier.mjs");
const binding = { sha: "a".repeat(40), run: "9", attempt: "1" };
const CASES = JSON.parse(readFileSync(join(__dirname, "fixtures", "pstack-verifier", "plan-grounding-cases.json"), "utf8"));
const request = (files, title = "HTPR-9670 [IMPROVE] Phone chat composer keeps its mic") => ({
  ...binding,
  authors: ["codex"],
  baseSha: "b".repeat(40),
  title,
  body: "",
  diff: "",
  files,
  filesTruncated: false,
  boardPath: "/project?id={id}",
  taskPath: "/detail/project-{id}/1",
});

test("every grounding fixture is read the way the head source reads", async () => {
  const { review } = await import("../scripts/lib/pstack-ground.cjs");
  for (const [name, item] of Object.entries(CASES)) {
    const checked = review({ journeys: item.journeys, corpus: item.corpus, routes: item.routes, fixtures: "" });
    assert.deepEqual(checked.problems, item.problems, `${name}: ${item.why}`);
    assert.deepEqual(checked.dropped, item.dropped, `${name}: ${item.why}`);
  }
});

test("an unreadable head source checks no text and still rejects made up routes", async () => {
  const { review } = await import("../scripts/lib/pstack-ground.cjs");
  const found = review({ journeys: [{ journey: "change:primary", actions: [{ op: "click", text: "Anything" }, { op: "api", method: "GET", path: "/api/mcp/tasks/{task}", body: {}, expectStatus: 200, expectText: "" }], expect: [{ text: "Anything at all" }] }], corpus: "", routes: ["src/pages/api/chat/index.ts"] });
  assert.deepEqual(found.problems, ["change:primary step 2 api: /api/mcp/tasks/{task} is not a route in the head source"]);
  assert.equal(found.readable, false);
});

test("made up text gets one re-plan that names the offending step", async () => {
  const { planFromRequest } = await load();
  const bad = CASES["pr-3846-made-up-selectors"];
  const answers = [
    { actions: bad.journeys[0].actions, expect: bad.journeys[0].expect, reason: "the palette" },
    { actions: [{ op: "fill", label: "Describe the task", value: "fix login bug" }, { op: "click", text: "Send" }], expect: [{ text: "Describe the task" }], reason: "the writer field" },
  ];
  const prompts = [];
  const plan = await planFromRequest(request(["src/lib/tasks/writer.ts"], "HTPR-9684 [IMPROVE] Task writer names its field"), {
    binding,
    pages: [],
    ground: bad,
    ask(prompt) { prompts.push(prompt); return answers[Math.min(prompts.length - 1, answers.length - 1)]; },
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /Earlier try: The head source holds only these names/);
  assert.match(prompts[1], /step 2 click: "New Task" is not in the head source/);
  assert.deepEqual(plan.actions, [{ op: "fill", label: "Describe the task", value: "fix login bug" }, { op: "click", text: "Send" }]);
  assert.equal(plan.unevaluated, "");
});

test("a plan that still names text the source lacks is not sure, not a failure", async () => {
  const { planFromRequest, decide } = await load();
  const bad = CASES["pr-3349-error-wording"];
  const answer = { actions: bad.journeys[0].actions, expect: bad.journeys[0].expect, reason: "the preference route" };
  const plan = await planFromRequest({ ...request(["src/lib/ai/model-preference.ts"], "HTPR-9019 [IMPROVE] Model preference names its model"), authors: ["grok"] }, {
    binding,
    altModel: "deepseek/deepseek-v4.1-flash",
    pages: [],
    ground: bad,
    ask() { return answer; },
  });
  assert.match(plan.unevaluated, /^plan used text\/selector not in source: change:primary step 1 api: "Invalid model preference" is not in the head source/);
  assert.equal(decide({ plan, evidence: null, binding }).verdict, "UNEVALUATED");
});

test("a plan whose only step is an unforceable failure is not sure, not a failure", async () => {
  const { planFromRequest } = await load();
  const answer = {
    actions: [{ op: "goto", path: "/project?id={id}" }],
    expect: [{ text: "Could not write your ticket" }],
    reason: "the writer error path",
  };
  const plan = await planFromRequest(request(["src/lib/tasks/writer.ts"], "HTPR-9684 [IMPROVE] Task writer names its field"), {
    binding,
    pages: [],
    ground: CASES["pr-3846-made-up-selectors"],
    ask() { return answer; },
  });
  assert.match(plan.unevaluated, /^plan expected a failure it cannot force: change:primary expect 1: expects an error and names no way to force it \(dropped\)/);
});


test("a parsed error expectation keeps its force and can be evaluated", async () => {
  const { planFromRequest, parsePlan } = await load();
  const ground = CASES["pr-3846-forceable-error"];
  const answer = ground.journeys[0];
  const plan = await planFromRequest(request(["src/lib/tasks/writer.ts"]), {
    binding, pages: [], ground, ask() { return parsePlan(JSON.stringify(answer)); },
  });
  assert.deepEqual(plan.expect, answer.expect);
  assert.deepEqual(plan.actions, answer.actions);
  assert.equal(plan.unevaluated, "");
});

test("a grounding retry that drops a failure assertion is unevaluated", async () => {
  const { planFromRequest, decide } = await load();
  for (const failure of [
    { actions: [{ op: "goto", path: "/chat" }], expect: [{ text: "Could not save" }] },
    { actions: [{ op: "goto", path: "/chat" }, { op: "api", method: "POST", path: "/api/chat", expectStatus: 400 }], expect: [] },
  ]) {
    let calls = 0;
    const plan = await planFromRequest(request(["src/lib/tasks/writer.ts"]), {
      binding, pages: [], ground: { corpus: '"Could not save"', routes: ["src/pages/api/chat.ts"] },
      ask() { calls += 1; return calls === 1 ? { actions: [{ op: "click", text: "Invented" }], expect: [] } : failure; },
    });
    assert.equal(calls, 2);
    assert.match(plan.unevaluated, /^plan used text\/selector not in source:/);
    assert.equal(decide({ plan, evidence: null, binding }).verdict, "UNEVALUATED");
  }
});

test("control names cannot be grounded by typed values or fixture prose", async () => {
  const { review } = await import("../scripts/lib/pstack-ground.cjs");
  const actions = [
    { op: "fill", label: "Title", value: "Invented Button" },
    { op: "click", text: "Invented Button" },
    { op: "fill", label: "Invented Button", value: "Title" },
    { op: "click", text: "seeded agent" },
    { op: "fill", label: "seeded agent", value: "Title" },
  ];
  const checked = review({ journeys: [{ journey: "change:primary", actions, expect: [{ text: "Invented Button" }] }], corpus: '<input aria-label="Title" />', fixtures: "seeded agent" });
  assert.deepEqual(checked.problems, actions.slice(1).map((action, index) => `change:primary step ${index + 2} ${action.op}: "${action.text ?? action.label}" is not in the head source`));
  assert.deepEqual(checked.dropped, []);
});

test("the head source is read from the pull request's own commit", async () => {
  const { headGrounding, groundingFiles } = await load();
  const sha = "c".repeat(40);
  const asked = [];
  const call = (args) => {
    asked.push(args[1]);
    if (args[1].includes("/git/trees/")) return JSON.stringify({ tree: [{ type: "blob", path: "src/pages/api/mcp/tasks/[id].ts" }, { type: "tree", path: "src" }] });
    return JSON.stringify({ content: Buffer.from('<button aria-label="Start dictation" />').toString("base64") });
  };
  const files = groundingFiles(["src/components/AI_CHAT/AI_Tiptap_Container.tsx", "tests/x.test.ts"], [{ via: ["src/components/AI_CHAT/AI_Tiptap_Container.tsx", "src/app/chat/ChatClient.tsx"] }]);
  assert.deepEqual(files, ["src/components/AI_CHAT/AI_Tiptap_Container.tsx", "src/app/chat/ChatClient.tsx"]);
  const ground = headGrounding({ repo: "acme/app", sha, files, call });
  assert.equal(ground.routes.length, 1);
  assert.match(ground.corpus, /aria-label="Start dictation"/);
  assert.ok(asked.every((url) => url.includes(sha)));
  assert.deepEqual(headGrounding({ repo: "", sha, files, call: () => { throw new Error("no call"); } }), { corpus: "", routes: [] });
});

test("shell entry files join grounding only when the tree holds them", async () => {
  const { groundingFiles, GROUND_FILE_LIMIT, SHELL_GROUND_FILES } = await load();
  const changed = Array.from({ length: GROUND_FILE_LIMIT + 4 }, (_, index) => `src/lib/tasks/held-${index}.ts`);
  const present = SHELL_GROUND_FILES.slice(0, 3);
  assert.deepEqual(groundingFiles(changed, [{ via: [changed[GROUND_FILE_LIMIT]] }], [...changed, ...present]), [...changed.slice(0, GROUND_FILE_LIMIT), ...present]);
  assert.deepEqual(groundingFiles(changed, []), changed.slice(0, GROUND_FILE_LIMIT));
  assert.deepEqual(groundingFiles([present[0]], [], [present[0]]), [present[0]]);
  assert.deepEqual(groundingFiles([changed[0]], [], [SHELL_GROUND_FILES[3]]), [changed[0], SHELL_GROUND_FILES[3]]);
});

test("global shell entry buttons are grounded from the head commit", async () => {
  const { headGrounding, groundJourneys, SHELL_GROUND_FILES } = await load();
  const sha = "d".repeat(40);
  const root = join(__dirname, "..");
  const call = (args) => {
    const url = args[1];
    if (url.includes("/git/trees/")) return JSON.stringify({ tree: [...SHELL_GROUND_FILES, "src/lib/tasks/saveLimit.ts"].map((path) => ({ type: "blob", path })) });
    const file = /\/contents\/(.+)\?ref=/.exec(url)[1];
    const text = file === "src/lib/tasks/saveLimit.ts" ? '<button aria-label="Save draft" />' : readFileSync(join(root, file), "utf8");
    return JSON.stringify({ content: Buffer.from(text).toString("base64") });
  };
  const ground = headGrounding({ repo: "acme/app", sha, files: ["src/lib/tasks/saveLimit.ts"], call });
  assert.match(ground.corpus, /aria-label="New Task"/);
  assert.match(ground.corpus, /aria-label="Commands"/);
  const entries = [
    { journey: "change:primary", actions: [{ op: "click", text: "New Task" }], expect: [] },
    { journey: "change:phone", actions: [{ op: "click", text: "Commands" }], expect: [] },
  ];
  assert.deepEqual(groundJourneys(entries, ground).problems, []);
  const invented = groundJourneys([{ journey: "change:primary", actions: [{ op: "click", text: "Invented Shell Button" }], expect: [] }], ground);
  assert.deepEqual(invented.problems, ['change:primary step 1 click: "Invented Shell Button" is not in the head source']);
});

test("a goto must be a page the plain seeded user can open", async () => {
  const { review } = await import("../scripts/lib/pstack-ground.cjs");
  const routes = ["src/app/page.tsx", "src/app/(main)/project/page.tsx", "src/app/admin/flags/page.tsx", "src/app/admin/comp/page.tsx"];
  const problems = (path, held = routes) => review({ journeys: [{ journey: "change:primary", actions: [{ op: "goto", path }], expect: [] }], routes: held }).problems;
  for (const path of ["/admin", "/admin/flags", "/admin/flags/some-key", "/admin/comp?tab=all", "/ADMIN/flags"]) {
    for (const held of [routes, []]) assert.deepEqual(problems(path, held), [`change:primary step 1 goto: ${path} is owner-only: /admin/* returns 404 for the plain seeded smoke user`]);
  }
  for (const path of ["/", "/?tab=all", "/project?id={id}", "/project#top"]) assert.deepEqual(problems(path), [], path);
  assert.deepEqual(problems("/administrators"), ["change:primary step 1 goto: /administrators is not a route in the head source"]);
  assert.deepEqual(problems("/chat", ["src/pages/api/chat.ts"]), []);
});

test("a surface only an owner can open is never demanded of the plan", async () => {
  const { missedSurfaces } = await load();
  const opened = { actions: [{ op: "goto", path: "/project?id={id}" }] };
  assert.deepEqual(missedSurfaces(opened, [{ route: "/admin/flags" }]), []);
  assert.deepEqual(missedSurfaces(opened, [{ route: "/admin/flags" }, { route: "/chat" }]), ["/chat"]);
});

test("mcp api paths and query names are grounded in real routes and the api document", async () => {
  const { groundJourneys, groundOpenApi, withVerificationSteps } = await load();
  const routes = ["src/app/api/mcp/[...notFound]/route.ts", "src/app/api/mcp/drafts/route.ts", "src/app/api/mcp/drafts/[draft_id]/route.ts"];
  const openapi = groundOpenApi([]);
  const problems = (path, document = openapi) => groundJourneys([{ journey: "change:primary", actions: [{ op: "api", method: "GET", path, body: {}, expectStatus: 200, expectText: "" }], expect: [] }], { corpus: "", routes, openapi: document }).problems;
  assert.deepEqual(problems("/api/mcp/tasks/{task}"), ["change:primary step 1 api: /api/mcp/tasks/{task} is not a route in the head source"]);
  const [wrong] = problems("/api/mcp/drafts?task={task}");
  assert.match(wrong, /unknown query parameter task; valid query parameters are .*project_id.*task_id/);
  for (const path of ["/api/mcp/drafts", "/api/mcp/drafts?task_id={task}", "/api/mcp/drafts?project_id={id}&task_id={task}"]) assert.deepEqual(problems(path), [], path);
  assert.deepEqual(problems("/api/mcp/drafts?task={task}", null), []);
  assert.equal(groundOpenApi(["src/generated/openapi.json"]), null);
  const planned = { actions: [{ op: "api", method: "GET", path: "/api/mcp/drafts?task_id={task}" }], expect: [] };
  const body = "## Verification\n\n- `GET /api/mcp/drafts?task={task}` returns 200";
  assert.deepEqual(withVerificationSteps(planned, body, { routes, openapi }).actions, planned.actions);
  assert.notDeepEqual(withVerificationSteps(planned, body, { routes }).actions, planned.actions);
});

test("the plan shapes shown to the planner pass grounding themselves", async () => {
  const { buildPrompt, groundJourneys, groundOpenApi } = await load();
  const routes = ["src/app/project/page.tsx", "src/app/api/mcp/[...notFound]/route.ts", "src/app/api/mcp/comments/route.ts"];
  for (const headless of [true, false]) {
    const shape = JSON.parse(/^Shape: (.+)$/m.exec(buildPrompt({ kind: "plan", title: "", body: "", diff: "", headless }))[1]);
    assert.deepEqual(groundJourneys([{ journey: "change:primary", ...shape }], { corpus: "", routes, openapi: groundOpenApi([]) }).problems, []);
  }
});
