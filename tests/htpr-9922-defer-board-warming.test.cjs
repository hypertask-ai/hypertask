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
const cardPrefetch = "src/lib/navigation/cardPrefetchIntent.ts";
function expression(file, predicate, environment) {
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
    return loadModule(subject, { "test-env": environment }).result;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
const variable = name => node => ts.isVariableDeclaration(node) && node.name.getText() === name;
const effect = (...dependencies) => node => ts.isCallExpression(node) && node.expression.getText() === "useEffect" &&
  node.arguments[1] && dependencies.every(dependency => node.arguments[1].elements.some(element => element.getText() === dependency));

function fixture(t, options = {}) {
  const dom = new JSDOM('<div id="sectionsContainer"></div><div id="task-1" tabindex="0"><span>Card</span></div>');
  t.after(() => dom.window.close());
  const { window } = dom;
  window.innerWidth = options.width ?? 1440;
  Object.defineProperty(window.navigator, "connection", { value: { saveData: options.saveData } });
  const imports = [];
  const environment = {
    window, document: window.document, Element: window.Element, Event: window.Event,
    accountId: 7, currentUser: { id: 7 }, pathname: options.pathname ?? "/project", PRODUCT_PERFORMANCE_READY_EVENT: "ready",
    loadTaskDetail: () => { imports.push("shell"); return Promise.resolve({}); },
    loadTicketShell: () => { imports.push("first page"); return Promise.resolve(); },
  };
  return {
    environment, imports,
    mount: () => expression(navigation, effect("accountId", "currentUser?.id", "pathname"), environment)(),
    ready() { window.dispatchEvent(new window.Event("ready")); },
    pointer(type, target = environment.document.getElementById("task-1").firstChild) { target.dispatchEvent(new window.Event(type, { bubbles: true })); },
  };
}
const fullTicketLoads = f => f.imports.filter(item => item === "shell").length;

for (const options of [{ pathname: "/project" }, { pathname: "/inbox" }, { width: 390 }, { saveData: true }]) {
  test(`readiness loads only the small first page; the full ticket waits for intent ${JSON.stringify(options)}`, t => {
    const f = fixture(t, options);
    const cleanup = f.mount();
    assert.deepEqual(f.imports, []);
    f.ready();
    assert.deepEqual(f.imports, ["first page"]);
    f.pointer("pointerdown"); f.pointer("pointerdown");
    assert.equal(fullTicketLoads(f), 1);
    cleanup();
  });
}

for (const type of ["pointerover", "pointerdown"]) {
  for (const pathname of ["/project", "/my-tasks"]) test(`${pathname} ${type} warms immediately without readiness`, t => {
    const f = fixture(t, { width: 390, saveData: true, pathname });
    const cleanup = f.mount();
    f.pointer(type);
    assert.deepEqual(f.imports, ["first page", "shell"]);
    f.ready(); f.pointer(type);
    assert.equal(fullTicketLoads(f), 1);
    cleanup();
  });
}

test("unrelated hover does not count as intent; cleanup removes every listener", t => {
  const f = fixture(t);
  const cleanup = f.mount();
  f.pointer("pointerover", f.environment.document.body);
  assert.deepEqual(f.imports, []);
  cleanup(); f.pointer("pointerdown"); f.ready();
  assert.deepEqual(f.imports, []);
});

function cardHarness(t) {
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
    listenForCardIntent: loadModule(path.join(__dirname, "..", cardPrefetch), {}).listenForCardIntent,
    prefetchTaskDetail: () => { prefetches += 1; },
    taskRef: { current: document.getElementById("task-1") },
    useCallback: callback => callback,
    setHover() {}, prefetchHoverTimeout: { current: null }, clearPrefetchHoverTimeout() {},
    setTimeout: callback => { timers.set(++sequence, callback); return sequence; },
  };
  const mount = (active, isActive) => expression(
    card,
    effect("active", "isActive", "prefetchTaskDetail", "deferBoardWarming"),
    { ...environment, active, isActive, deferBoardWarming: true },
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

test("programmatic mount activation does not prefetch", t => {
  const h = cardHarness(t);
  const cleanup = h.mount(true, true);
  assert.equal(h.prefetches, 0, "programmatic mount focus");
  cleanup();
});

test("hover and touch still prefetch", t => {
  const h = cardHarness(t);
  h.mount(true, true);
  assert.equal(h.prefetches, 0);
  expression(card, variable("handleMouseEnter"), h.environment)();
  h.step();
  assert.equal(h.prefetches, 1, "hover timeout");
  expression(card, variable("handleTouchStart"), h.environment)();
  assert.equal(h.prefetches, 2, "touch start");
});

test("keydown followed by card activation prefetches immediately", t => {
  const h = cardHarness(t);
  const cleanupIdle = h.mount(false, false);
  assert.equal(h.prefetches, 0);
  h.keydown();
  assert.equal(h.prefetches, 0, "keydown alone is not intent");
  const cleanupActive = h.mount(true, true);
  assert.equal(h.prefetches, 1, "recent keyboard navigation prefetches");
  cleanupActive();
  cleanupIdle();
});

test("pointerdown prefetches immediately and cleanup removes listeners", t => {
  const h = cardHarness(t);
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
