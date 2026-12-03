const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const navigation = "src/components/PageComponents/TaskDetail/CachedTaskDetailNavigation.tsx";
const card = "src/components/PageComponents/Kanban/KanbanTaskComponents/task.tsx";
const keyboard = "src/hooks/Homepage/useHandleKeyDownOperations.ts";
const cardPrefetch = "src/hooks/Task Detail/usePrefetchTaskDetail.ts";
function expression(file, predicate, environment, modules = {}) {
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(__dirname, "..", file), "utf8"), ts.ScriptTarget.Latest, true);
  let match;
  function visit(node) {
    if (!match && predicate(node)) match = node;
    if (!match) ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(match, `Missing runtime boundary in ${file}`);
  let node = ts.isVariableDeclaration(match) ? match.initializer : match.arguments[0];
  if (ts.isCallExpression(node)) node = node.arguments[0];
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "htpr-9922-"));
  const subject = path.join(directory, "subject.ts");
  try {
    fs.writeFileSync(subject, `const { ${Object.keys(environment).join(", ")} } = require("test-env");\nexport const result = (${node.getText(source)});`);
    return loadModule(subject, Object.assign(modules, { "test-env": environment })).result;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
const variable = name => node => ts.isVariableDeclaration(node) && node.name.getText() === name;
const effect = (...dependencies) => node => ts.isCallExpression(node) && node.expression.getText() === "useEffect" &&
  node.arguments[1] && dependencies.every(dependency => node.arguments[1].elements.some(element => element.getText() === dependency));

function fixture(t, enabled, options = {}) {
  const dom = new JSDOM('<div id="sectionsContainer"></div><div id="task-1" tabindex="0"><span>Card</span></div><div id="task-2" tabindex="0"></div>');
  t.after(() => dom.window.close());
  const { window } = dom;
  const timers = new Map();
  let sequence = 0;
  const schedule = callback => { timers.set(++sequence, callback); return sequence; };
  for (const name of ["setTimeout", "requestAnimationFrame", "requestIdleCallback"]) window[name] = schedule;
  for (const name of ["clearTimeout", "cancelAnimationFrame", "cancelIdleCallback"]) window[name] = id => timers.delete(id);
  window.innerWidth = options.width ?? 1440;
  Object.defineProperty(window.navigator, "connection", { value: { saveData: options.saveData } });
  if (options.noIdle) delete window.requestIdleCallback;
  const imports = [];
  let prefetches = 0;
  const environment = {
    window, document: window.document, Element: window.Element, Event: window.Event,
    accountId: 7, currentUser: { id: 7 }, pathname: options.pathname ?? "/project",
    deferBoardWarming: enabled, PRODUCT_PERFORMANCE_READY_EVENT: "ready",
    loadTaskDetail: () => { imports.push("shell"); return Promise.resolve({}); },
    active: true, isActive: true, taskRef: { current: window.document.getElementById("task-1") },
    prefetchTaskDetail: () => { prefetches++; }, setHover() {},
    prefetchHoverTimeout: { current: null }, clearPrefetchHoverTimeout() {},
    setTimeout: schedule,
  };
  const modules = {};
  for (const [, specifier] of fs.readFileSync(path.join(__dirname, "..", navigation), "utf8").matchAll(/^\s+import\("([^"]+)"\)/gm)) {
    Object.defineProperty(modules, specifier, { enumerable: true, get: () => { imports.push(specifier); return { ensureEmojiData() {} }; } });
  }
  environment.warmTaskDetail = expression(navigation, variable("warmTaskDetail"), environment, modules);
  environment.listenForCardIntent = expression(cardPrefetch, variable("listenForCardIntent"), environment);
  return {
    environment, imports, get prefetches() { return prefetches; }, timers,
    step() { const pending = [...timers.values()]; timers.clear(); for (const callback of pending) callback(); },
    ready() { window.dispatchEvent(new window.Event("ready")); },
    pointer(type, target = environment.taskRef.current.firstChild) { target.dispatchEvent(new window.Event(type, { bubbles: true })); },
  };
}

for (const pathname of ["/project", "/inbox"]) {
  test(`flag off: ${pathname} retains two-frame full-editor warming and initial-focus prefetch`, async t => {
    const f = fixture(t, false, { pathname });
    const cleanup = expression(navigation, effect("pathname", "deferBoardWarming"), f.environment)();
    assert.deepEqual(f.imports, []);
    f.step(); f.step(); f.step();
    await Promise.resolve(); await Promise.resolve();
    assert.ok(f.imports.includes("shell"));
    for (const specifier of ["@/lib/constants/emojiData", "@/firebase", "firebase/messaging", "@/components/RTE/Extensions/lazyEmojiData"]) assert.ok(f.imports.includes(specifier));
    expression(card, effect("prefetchTaskDetail"), f.environment)();
    assert.equal(f.prefetches, 1);
    cleanup();
  });
  test(`flag on: ${pathname} waits for readiness, settle, then idle and loads only the shell`, t => {
    const f = fixture(t, true, { pathname });
    const cleanup = expression(navigation, effect("pathname", "deferBoardWarming"), f.environment)();
    f.step(); f.step(); f.step();
    assert.deepEqual(f.imports, []);
    f.ready();
    assert.deepEqual(f.imports, []);
    f.step();
    assert.deepEqual(f.imports, []);
    f.step();
    assert.deepEqual(f.imports, ["shell"]);
    f.ready(); f.pointer("pointerdown"); f.step();
    assert.deepEqual(f.imports, ["shell"]);
    cleanup();
  });
}

for (const type of ["pointerover", "pointerdown"]) {
  for (const pathname of ["/project", "/my-tasks"]) test(`flag on: ${pathname} ${type} warms immediately without readiness`, t => {
    const f = fixture(t, true, { width: 390, saveData: true, pathname });
    const cleanup = expression(navigation, effect("pathname", "deferBoardWarming"), f.environment)();
    f.pointer(type);
    assert.deepEqual(f.imports, ["shell"]);
    f.ready(); f.step(); f.pointer(type);
    assert.deepEqual(f.imports, ["shell"]);
    cleanup();
  });
}

test("flag on: unrelated hover does not count as intent; cleanup cancels warming", t => {
  const f = fixture(t, true);
  const cleanup = expression(navigation, effect("pathname", "deferBoardWarming"), f.environment)();
  f.pointer("pointerover", f.environment.document.body);
  f.ready();
  assert.deepEqual(f.imports, []);
  cleanup(); f.step(); f.pointer("pointerdown"); f.ready();
  assert.deepEqual(f.imports, []);
  assert.equal(f.timers.size, 0);
});

test("flag on: browsers without idle callbacks still wait for readiness and settle", t => {
  const f = fixture(t, true, { noIdle: true });
  const cleanup = expression(navigation, effect("pathname", "deferBoardWarming"), f.environment)();
  f.step(); assert.deepEqual(f.imports, []);
  f.ready(); assert.deepEqual(f.imports, []);
  f.step(); assert.deepEqual(f.imports, ["shell"]);
  cleanup();
});

test("flag off: phone pointerdown retains immediate full warming before readiness", async t => {
  const f = fixture(t, false, { width: 390 });
  const cleanup = expression(navigation, effect("pathname", "deferBoardWarming"), f.environment)();
  f.step(); assert.deepEqual(f.imports, []);
  f.pointer("pointerdown");
  await Promise.resolve(); await Promise.resolve();
  assert.ok(f.imports.includes("shell"));
  assert.ok(f.imports.includes("firebase/messaging"));
  cleanup();
});

for (const options of [{ width: 390 }, { saveData: true }]) test(`flag on: constrained connection or phone needs intent ${JSON.stringify(options)}`, t => {
  const f = fixture(t, true, options);
  const cleanup = expression(navigation, effect("pathname", "deferBoardWarming"), f.environment)();
  f.ready(); f.step(); f.step();
  assert.deepEqual(f.imports, []);
  f.pointer("pointerdown");
  assert.deepEqual(f.imports, ["shell"]);
  cleanup();
});

test("flag on: unmount cancels a pending idle callback", t => {
  const f = fixture(t, true);
  const cleanup = expression(navigation, effect("pathname", "deferBoardWarming"), f.environment)();
  f.ready(); f.step();
  assert.equal(f.timers.size, 1);
  cleanup(); f.step();
  assert.deepEqual(f.imports, []);
});

for (const enabled of [false, true]) test(`flag ${enabled ? "on" : "off"}: user pointer and keyboard prefetch remain immediate`, t => {
  const f = fixture(t, enabled);
  const env = f.environment;
  const cleanup = expression(card, effect("prefetchTaskDetail"), env)();
  assert.equal(f.prefetches, enabled ? 0 : 1, "programmatic initial activation");
  const baseline = f.prefetches;
  expression(card, variable("handleMouseEnter"), env)(); f.step();
  expression(card, variable("handleTouchStart"), env)();
  assert.equal(f.prefetches, baseline + 2);
  const destination = { ...env, active: false, isActive: false, taskRef: { current: env.document.getElementById("task-2") } };
  const cleanupDestination = expression(card, effect("prefetchTaskDetail"), destination)();
  const down = expression(keyboard, variable("handleKeyDown"), {
    ...env, isApple: false, resetShowCommands() {}, isFavoriteBoardShortcut: () => false,
    returnIfModalOrInputActive: () => false, filteredSections: [{}], getActiveItem: () => 1,
    isAIChatElementFocused: () => false, _currentProject: {}, undoData: [], appShellRailOn: false,
    spaceship: { focus: { down() { env.document.getElementById("task-2").focus(); } } },
  });
  const cleanupKeyboard = expression(keyboard, effect("deferBoardWarming"), { ...env, handleKeyDown: down, throttle: handler => handler })();
  env.document.dispatchEvent(new env.window.KeyboardEvent("keydown", { key: "ArrowDown", keyCode: 40, bubbles: true, cancelable: true }));
  assert.equal(env.document.activeElement.id, "task-2");
  assert.equal(f.prefetches, baseline + 2 + Number(enabled));
  if (!enabled) {
    expression(card, effect("prefetchTaskDetail"), { ...destination, active: true, isActive: true })();
    assert.equal(f.prefetches, baseline + 3, "legacy activation after keyboard focus");
  }
  cleanupDestination?.();
  cleanupKeyboard();
  if (enabled) {
    f.pointer("pointerdown");
    assert.equal(f.prefetches, baseline + 4);
    cleanup(); f.pointer("pointerdown");
    assert.equal(f.prefetches, baseline + 4);
  }
});
