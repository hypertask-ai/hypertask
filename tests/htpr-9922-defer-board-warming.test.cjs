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

const cardPrefetchStubs = {
  react: { useCallback: callback => callback },
  "@tanstack/react-query": { useQueryClient: () => ({}) },
  "@/lib/constants": { default: {} },
  "@/lib/configs/taskDetail.config": { default: { queryKeys: {} } },
  "@/models/model": {},
  "@/hooks/MultiPages/Tasks/useGetTask": { fetchSingleTask: async () => ({}) },
  "@/utils/api/global": { default: {} },
  "@/utils/api/Task Detail": { fetchCommentsHelper: async () => ({}), getAllFollowers: async () => [], getDraftsHelper: async () => ({}) },
  "@/lib/taskDetailReads": { fetchScopedTaskDetail: async () => ({}), fetchTaskDetailMeta: async () => undefined, taskDetailReadKey: () => [], TASK_DETAIL_READ_FRESH_MS: 0 },
};

function fixture(t, enabled, options = {}) {
  const dom = new JSDOM('<div id="sectionsContainer"></div><div id="task-1" tabindex="0"><span>Card</span></div>');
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
  const environment = {
    window, document: window.document, Element: window.Element, Event: window.Event,
    accountId: 7, currentUser: { id: 7 }, pathname: options.pathname ?? "/project",
    deferBoardWarming: enabled, PRODUCT_PERFORMANCE_READY_EVENT: "ready",
    loadTaskDetail: () => { imports.push("shell"); return Promise.resolve({}); },
    setTimeout: schedule,
  };
  const modules = {};
  for (const [, specifier] of fs.readFileSync(path.join(__dirname, "..", navigation), "utf8").matchAll(/^\s+import\("([^"]+)"\)/gm)) {
    Object.defineProperty(modules, specifier, { enumerable: true, get: () => { imports.push(specifier); return { ensureEmojiData() {} }; } });
  }
  environment.warmTaskDetail = expression(navigation, variable("warmTaskDetail"), environment, modules);
  return {
    environment, imports, timers,
    step() { const pending = [...timers.values()]; timers.clear(); for (const callback of pending) callback(); },
    ready() { window.dispatchEvent(new window.Event("ready")); },
    pointer(type, target = environment.document.getElementById("task-1").firstChild) { target.dispatchEvent(new window.Event(type, { bubbles: true })); },
  };
}

for (const pathname of ["/project", "/inbox"]) {
  test(`flag off: ${pathname} retains two-frame full-editor warming and pointer warming`, async t => {
    const f = fixture(t, false, { pathname });
    const cleanup = expression(navigation, effect("pathname", "deferBoardWarming"), f.environment)();
    assert.deepEqual(f.imports, []);
    f.step(); f.step(); f.step();
    await Promise.resolve(); await Promise.resolve();
    assert.ok(f.imports.includes("shell"));
    for (const specifier of ["@/lib/constants/emojiData", "@/firebase", "firebase/messaging", "@/components/RTE/Extensions/lazyEmojiData"]) assert.ok(f.imports.includes(specifier));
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

function cardHarness(t, enabled) {
  const dom = new JSDOM('<div id="task-1" tabindex="0"><span>Card</span></div>');
  t.after(() => dom.window.close());
  const { window } = dom;
  const document = window.document;
  const documentKeyDowns = new Set();
  const addListener = document.addEventListener.bind(document);
  const removeListener = document.removeEventListener.bind(document);
  document.addEventListener = (type, listener, options) => {
    if (type === "keydown") documentKeyDowns.add(listener);
    return addListener(type, listener, options);
  };
  document.removeEventListener = (type, listener, options) => {
    if (type === "keydown") documentKeyDowns.delete(listener);
    return removeListener(type, listener, options);
  };
  const timers = new Map();
  let sequence = 0;
  let prefetches = 0;
  const environment = {
    window, document, Event: window.Event, KeyboardEvent: window.KeyboardEvent,
    listenForCardIntent: loadModule(path.join(__dirname, "..", cardPrefetch), cardPrefetchStubs).listenForCardIntent,
    prefetchTaskDetail: () => { prefetches += 1; },
    taskRef: { current: document.getElementById("task-1") },
    useCallback: callback => callback,
    setHover() {}, prefetchHoverTimeout: { current: null }, clearPrefetchHoverTimeout() {},
    setTimeout: callback => { timers.set(++sequence, callback); return sequence; },
  };
  const mount = (active, isActive) => expression(
    card,
    effect("active", "isActive", "prefetchTaskDetail", "deferBoardWarming"),
    { ...environment, active, isActive, deferBoardWarming: enabled },
  )();
  return {
    window, document, environment, mount,
    get prefetches() { return prefetches; },
    get documentKeyDowns() { return documentKeyDowns.size; },
    step() { const pending = [...timers.values()]; timers.clear(); for (const callback of pending) callback(); },
    keydown(key = "ArrowDown") { document.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); },
    pointerDown() { document.getElementById("task-1").dispatchEvent(new window.Event("pointerdown", { bubbles: true })); },
  };
}

for (const enabled of [false, true]) test(`flag ${enabled ? "on" : "off"}: programmatic mount activation`, t => {
  const h = cardHarness(t, enabled);
  const cleanup = h.mount(true, true);
  assert.equal(h.prefetches, enabled ? 0 : 1, "programmatic mount focus");
  if (cleanup) cleanup();
});

test("flag on: hover and touch still prefetch", t => {
  const h = cardHarness(t, true);
  h.mount(true, true);
  assert.equal(h.prefetches, 0);
  expression(card, variable("handleMouseEnter"), h.environment)();
  h.step();
  assert.equal(h.prefetches, 1, "hover timeout");
  expression(card, variable("handleTouchStart"), h.environment)();
  assert.equal(h.prefetches, 2, "touch start");
});

test("flag on: keydown followed by card activation prefetches immediately", t => {
  const h = cardHarness(t, true);
  const cleanupIdle = h.mount(false, false);
  assert.equal(h.prefetches, 0);
  h.keydown();
  assert.equal(h.prefetches, 0, "keydown alone is not intent");
  const cleanupActive = h.mount(true, true);
  assert.equal(h.prefetches, 1, "recent keyboard navigation prefetches");
  cleanupActive();
  cleanupIdle();
});

test("flag on: pointerdown prefetches immediately and cleanup removes listeners", t => {
  const h = cardHarness(t, true);
  const cleanup = h.mount(true, true);
  assert.equal(h.documentKeyDowns, 1);
  h.pointerDown();
  assert.equal(h.prefetches, 1, "pointerdown prefetches immediately");
  cleanup();
  assert.equal(h.documentKeyDowns, 0);
  h.pointerDown();
  h.keydown();
  assert.equal(h.prefetches, 1, "listeners removed on cleanup");
});
