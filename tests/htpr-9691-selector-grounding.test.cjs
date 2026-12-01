const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");

const load = () => import("../scripts/pstack-verifier.mjs");
const binding = { sha: "a".repeat(40), run: "9", attempt: "1" };
const CASES = JSON.parse(readFileSync(join(__dirname, "fixtures", "pstack-verifier", "plan-selectors-loading-cases.json"), "utf8"));
const request = (files, title = "HTPR-9670 [IMPROVE] Phone chat composer keeps its mic") => ({
  ...binding,
  baseSha: "b".repeat(40),
  authors: ["codex", "deepseek"],
  title,
  body: "",
  diff: "",
  files,
  filesTruncated: false,
  boardPath: "/project?id={id}",
  taskPath: "/detail/project-{id}/1",
});

test("invalid author metadata stops the planner before asking for a plan", async () => {
  const { planFromRequest, driveNeeded, askNeeded } = await load();
  for (const authors of [undefined, [], ["unknown"], ["deepseek", "codex"], ["codex", "codex"]]) {
    let calls = 0;
    const plan = await planFromRequest({ ...request(["src/components/AI_CHAT/AI_Tiptap_Container.tsx"]), authors }, {
      binding,
      altModel: "zai/glm-5.3-flash",
      ask() { calls++; throw new Error("invalid authors must not reach the planner"); },
    });
    assert.equal(calls, 0);
    assert.equal(plan.unevaluated, "author model unknown");
    assert.equal(driveNeeded(plan), false);
    assert.equal(askNeeded(plan), false);
  }
});

test("an icon-only control is clicked by its accessible name or data-testid, never by text it does not show", async () => {
  const { review } = await import("../scripts/lib/pstack-ground.cjs");
  const item = CASES["pr-3844-icon-only-dictation"];
  const checked = review({ journeys: item.journeys, corpus: item.corpus, routes: item.routes });
  assert.deepEqual(checked.problems, item.problems, item.why);
  assert.deepEqual(checked.dropped, item.dropped);
});

test("the planner is given the real selectors of the changed components", async () => {
  const { planFromRequest } = await load();
  const ground = CASES["pr-3844-icon-only-dictation"];
  const prompts = [];
  const plan = await planFromRequest(request(["src/components/AI_CHAT/AI_Tiptap_Container.tsx"]), {
    binding,
    altModel: "zai/glm-5.3-flash",
    pages: [],
    ground,
    ask(prompt) {
      prompts.push(prompt);
      return { actions: [{ op: "goto", path: "/chat" }, { op: "click", text: "Start dictation" }], expect: [{ path: "/chat" }], reason: "the mic on the phone composer" };
    },
  });
  assert.deepEqual(plan.authorFamilies, ["codex", "deepseek"]);
  assert.equal(plan.verifierModel, "zai/glm-5.3-flash");
  assert.match(prompts[0], /DATA: REAL CONTROLS IN THE HEAD SOURCE/);
  assert.match(prompts[0], /data-testid: chat-mic, chat-mic-agent, chat-mic-user/);
  assert.match(prompts[0], /accessible names \(aria-label/);
  assert.match(prompts[0], /placeholder \(not visible text, never expect it\): Message/);
  assert.match(prompts[0], /An icon-only control has no visible text/);
  assert.deepEqual(plan.actions, [{ op: "goto", path: "/chat" }, { op: "click", text: "Start dictation" }]);
  assert.equal(plan.unevaluated, "");
});

test("a plan that clicks text the component does not show gets one re-plan that names the step", async () => {
  const { planFromRequest } = await load();
  const item = CASES["pr-3844-icon-only-dictation"];
  const answers = [
    { actions: item.journeys[0].actions, expect: [{ path: "/chat" }], reason: "the mic" },
    { actions: [{ op: "goto", path: "/chat" }, { op: "click", testid: "chat-mic" }], expect: [{ path: "/chat" }], reason: "the mic by test id" },
  ];
  const prompts = [];
  const plan = await planFromRequest(request(["src/components/AI_CHAT/AI_Tiptap_Container.tsx"]), {
    binding,
    altModel: "zai/glm-5.3-flash",
    pages: [],
    ground: item,
    ask(prompt) { prompts.push(prompt); return answers[Math.min(prompts.length - 1, answers.length - 1)]; },
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /change:primary step 2 click: "Mic" is not in the head source/);
  assert.deepEqual(plan.actions, [{ op: "goto", path: "/chat" }, { op: "click", testid: "chat-mic" }]);
  assert.equal(plan.unevaluated, "");
});

test("placeholder-only text is not a control name, but matching accessible names and testids remain valid", async () => {
  const { review } = await import("../scripts/lib/pstack-ground.cjs");
  const actions = [{ op: "click", text: "Search projects" }, { op: "fill", label: "Search projects", value: "Smoke" }];
  for (const attribute of ['placeholder="Search projects"', "placeholder={'Search projects'}", 'aria-placeholder="Search projects"']) {
    const checked = review({ journeys: [{ journey: "change:primary", actions, expect: [] }], corpus: `<input ${attribute} />` });
    assert.deepEqual(checked.problems, [
      'change:primary step 1 click: "Search projects" is not in the head source',
      'change:primary step 2 fill: "Search projects" is not in the head source',
    ]);
    assert.deepEqual(checked.dropped, []);
    const named = review({
      journeys: [{ journey: "change:primary", actions: [...actions, { op: "click", testid: "project-search" }], expect: [] }],
      corpus: `<input ${attribute} aria-label="Search projects" data-testid="project-search" />`,
    });
    assert.deepEqual(named.problems, []);
    assert.deepEqual(named.journeys[0].actions, [...actions, { op: "click", testid: "project-search" }]);
  }
});

test("a placeholder-only control triggers a re-plan instead of reaching the driver", async () => {
  const { planFromRequest } = await load();
  const prompts = [];
  const plan = await planFromRequest(request(["src/components/AI_CHAT/AI_Tiptap_Container.tsx"]), {
    binding,
    altModel: "zai/glm-5.3-flash",
    pages: [],
    ground: { corpus: '<input placeholder="Search projects" aria-label="Project search" />', routes: [] },
    ask(prompt) {
      prompts.push(prompt);
      return { actions: [{ op: "goto", path: "/chat" }, { op: "fill", label: prompts.length === 1 ? "Search projects" : "Project search", value: "Smoke" }], expect: [{ text: "Smoke" }], reason: "search projects" };
    },
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /change:primary step 2 fill: "Search projects" is not in the head source/);
  assert.deepEqual(plan.actions, [{ op: "goto", path: "/chat" }, { op: "fill", label: "Project search", value: "Smoke" }]);
  assert.equal(plan.unevaluated, "");
});

test("accessible-only attributes are not advertised or accepted as displayed text", async () => {
  const { controls, controlsBlock, review } = await import("../scripts/lib/pstack-ground.cjs");
  for (const attribute of ['aria-label="Start dictation"', "aria-label={'Start dictation'}", 'ariaLabel="Start dictation"', 'ariaLabel={"Start dictation"}', 'title="Start dictation"', 'alt="Start dictation"', 'aria-description="Start dictation"', 'ariaDescription={"Start dictation"}']) {
    const corpus = `<button ${attribute} data-testid="chat-mic" /><button>Send</button><Field label="Message" />`;
    assert.deepEqual(controls(corpus).texts, ["Message", "Send"]);
    assert.match(controlsBlock(corpus), /visible text: Message, Send$/);
    const actions = [{ op: "click", testid: "chat-mic" }];
    const checked = review({ journeys: [{ actions, expect: [{ text: "Start dictation" }, { text: "Send" }, { text: "Message" }] }], corpus });
    assert.deepEqual(checked.problems, ['change:primary expect 1: "Start dictation" is not visible text']);
    assert.deepEqual(checked.journeys[0].actions, actions);
    assert.deepEqual(checked.dropped, []);
    const displayed = review({ journeys: [{ actions, expect: [{ text: "Start dictation" }] }], corpus: `${corpus}<span>Start dictation</span>` });
    assert.deepEqual(displayed.problems, []);
  }
});

test("rendered literal variables survive accessibility attribute filtering", async () => {
  const { review } = await import("../scripts/lib/pstack-ground.cjs");
  for (const name of ["title", "alt", "ariaLabel", "ariaDescription"]) {
    const corpus = `const ${name} = "Project settings"; const Screen = () => <><h1>{${name}}</h1><button title={"Copy > link"} aria-label={ready ? "Copy link" : "Copy address"} aria-description={describe({ text: "Copy details" })} /></>`;
    const checked = review({ journeys: [{ actions: [], expect: [{ text: "Project settings" }, { text: "Copy > link" }, { text: "Copy link" }, { text: "Copy address" }, { text: "Copy details" }] }], corpus });
    assert.deepEqual(checked.problems, [
      'change:primary expect 2: "Copy > link" is not visible text',
      'change:primary expect 3: "Copy link" is not visible text',
      'change:primary expect 4: "Copy address" is not visible text',
      'change:primary expect 5: "Copy details" is not visible text',
    ]);
    assert.deepEqual(checked.dropped, []);
  }
});

test("title-only icon controls advertise role names without claiming visible text", async () => {
  const { controls, controlsBlock, review } = await import("../scripts/lib/pstack-ground.cjs");
  for (const attribute of ['title="Copy"', "title={'Copy'}"]) {
    const corpus = `<button ${attribute}><Copy /></button>`;
    assert.deepEqual(controls(corpus).names, ["Copy"]);
    assert.deepEqual(controls(corpus).texts, []);
    assert.match(controlsBlock(corpus), /accessible names \(aria-label, title, reach them by role and name\): Copy/);
    assert.doesNotMatch(controlsBlock(corpus), /visible text:/);
    const actions = [{ op: "click", text: "Copy" }];
    const checked = review({ journeys: [{ actions, expect: [{ text: "Copy" }] }], corpus });
    assert.deepEqual(checked.problems, ['change:primary expect 1: "Copy" is not visible text']);
    assert.deepEqual(checked.journeys[0].actions, actions);
    assert.deepEqual(review({ journeys: [{ actions, expect: [{ text: "Copy" }] }], corpus: `${corpus}<span>Copy</span>` }).problems, []);
  }
});

test("accessible names remain role/name click targets without becoming visible expectations", async () => {
  const { controlsBlock, review } = await import("../scripts/lib/pstack-ground.cjs");
  const corpus = '<button aria-label="Start dictation" data-testid="chat-mic" /><button ariaLabel={"Stop dictation"} /><button>Send</button>';
  assert.match(controlsBlock(corpus), /accessible names \(aria-label, title, reach them by role and name\): Start dictation, Stop dictation/);
  assert.match(controlsBlock(corpus), /visible text: Send$/);
  const actions = [{ op: "click", text: "Start dictation" }, { op: "click", text: "Stop dictation" }, { op: "click", testid: "chat-mic" }, { op: "click", text: "Send" }];
  const checked = review({ journeys: [{ actions, expect: [{ text: "Send" }] }], corpus });
  assert.deepEqual(checked.problems, []);
  assert.deepEqual(checked.journeys[0].actions, actions);
});

test("an accessible-only expectation triggers a re-plan using displayed text", async () => {
  const { planFromRequest } = await load();
  const prompts = [];
  const plan = await planFromRequest(request(["src/components/AI_CHAT/AI_Tiptap_Container.tsx"]), {
    binding,
    altModel: "zai/glm-5.3-flash",
    pages: [],
    ground: { corpus: '<button aria-label="Start dictation" data-testid="chat-mic" /><span>Listening</span>', routes: [] },
    ask(prompt) {
      prompts.push(prompt);
      return { actions: [{ op: "goto", path: "/chat" }, { op: "click", text: "Start dictation" }], expect: [{ text: prompts.length === 1 ? "Start dictation" : "Listening" }], reason: "start the mic" };
    },
  });
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /visible text: Listening/);
  assert.doesNotMatch(prompts[0], /visible text: [^\n]*Start dictation/);
  assert.match(prompts[1], /change:primary expect 1: "Start dictation" is not visible text/);
  assert.deepEqual(plan.actions, [{ op: "goto", path: "/chat" }, { op: "click", text: "Start dictation" }]);
  assert.deepEqual(plan.expect, [{ text: "Listening" }]);
  assert.equal(plan.unevaluated, "");
});

test("a click by data-testid is carried through the plan and a made up one is refused", async () => {
  const { allowAction } = await load();
  assert.deepEqual(allowAction({ op: "click", testid: "chat-mic" }), { op: "click", testid: "chat-mic" });
  assert.throws(() => allowAction({ op: "click", testid: "chat mic!" }), /testid is not allowed/);
});
