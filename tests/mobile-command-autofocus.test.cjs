const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { loadModule, loadSource } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const readSource = (relativePath) =>
  fs.readFileSync(path.join(root, relativePath), "utf8");

const pullDownCommandHosts = [
  "src/app/inbox/Inbox.tsx",
  "src/app/inbox/agent/AgentInbox.tsx",
  "src/components/PageComponents/Calendar/index.tsx",
];

test("pull-down command hosts retain synchronous keyboard activation", () => {
  for (const relativePath of pullDownCommandHosts) {
    if (relativePath === "src/app/inbox/Inbox.tsx") {
      const source = readSource(relativePath);
      assert.match(source, /const HypertasksCommands = loadedCommands \?\? commands/);
      assert.match(source, /useLayoutEffect\(\(\) => \{[\s\S]*?commandFocusProxy\.current\?\.focus\(\{ preventScroll: true \}\)/);
      assert.match(source, /<input[\s\S]*?ref=\{commandFocusProxy\}[\s\S]*?type="search"[\s\S]*?inputMode="search"/);
      assert.match(source, /focusProxy=\{commandFocusProxy\}/);
      continue;
    }
    const source = readSource(relativePath);

    assert.match(
      source,
      /import HypertasksCommands from ["']@\/components\/commands["'];/,
      `${relativePath} must statically import the palette`,
    );
    assert.doesNotMatch(
      source,
      /dynamic\(\(\) => import\(["']@\/components\/commands["']\)/,
      `${relativePath} must not defer the palette behind a dynamic import`,
    );
  }
});

test("mobile command input focuses only through the synchronous callback ref", () => {
  const source = readSource(
    "src/components/Modals/commands/HTC/commands.tsx",
  );

  assert.match(
    source,
    /if \(!input \|\| \(!isMobile && !focusProxy\)\) return;[\s\S]*?el\.focus\(\{ preventScroll: true \}\);/,
  );
  assert.match(source, /autoFocus=\{!isMobile\}[\s\S]*?id="htc-mobile-search"/);
});

test("mobile command search uses one flush rounded focus ring", () => {
  const commands = readSource(
    "src/components/Modals/commands/HTC/commands.tsx",
  );
  const searchInput = commands.slice(
    commands.indexOf("const searchInput"),
    commands.indexOf("if (isMobile)"),
  );

  assert.match(
    searchInput,
    /className="flex items-center gap-2\.5 rounded-\[4px\] px-4 ring-1 ring-inset ring-container-outline"/,
  );
  assert.doesNotMatch(searchInput, /\bm-2\b|bg-newcomment-well/);
});

test("mobile commands select no row until the user searches", async () => {
  const dom = new JSDOM('<div id="root"></div>', {
    url: "https://app.hypertask.ai/board",
  });
  const globalNames = [
    "window",
    "document",
    "HTMLElement",
    "IS_REACT_ACT_ENVIRONMENT",
  ];
  const previousGlobals = new Map(
    globalNames.map((name) => [
      name,
      Object.getOwnPropertyDescriptor(global, name),
    ]),
  );
  let reactRoot;

  try {
    global.window = dom.window;
    global.document = dom.window.document;
    global.HTMLElement = dom.window.HTMLElement;
    global.IS_REACT_ACT_ENVIRONMENT = true;
    const useHTC = loadModule("src/hooks/MultiPages/HTC/useHTC.tsx", {
      "@/lib/state": {
        useRecoilState: (state) => React.useState(state.default),
      },
      "@/store": {
        currentProjectAtom: { default: null },
        frequentlyUsedHTCAton: { default: {} },
      },
      "@/utils/getCurrentUser": { getCurrentUserFromCookies: () => null },
    }).default;
    const commandGroups = [{
      group: "Board",
      commandLists: [{
        key: "toggleBoardZoom",
        name: "Zoom board out",
        commandMode: 1,
        keywords: "zoom board",
      }],
    }];

    let onKeyChange;
    const Harness = () => {
      const commands = useHTC(commandGroups, commandGroups, false);
      onKeyChange = commands.onKeyChange;
      return React.createElement("output", {
        "data-selected": commands.selectedCommand?.key ?? "none",
      });
    };

    const container = document.getElementById("root");
    reactRoot = createRoot(container);
    await React.act(async () => {
      reactRoot.render(React.createElement(Harness));
    });
    assert.equal(container.querySelector("output").dataset.selected, "none");

    await React.act(async () => {
      onKeyChange({ target: { value: "zoom" } });
    });
    assert.equal(
      container.querySelector("output").dataset.selected,
      "toggleBoardZoom",
    );

    await React.act(async () => {
      onKeyChange({ target: { value: "" } });
    });
    assert.equal(container.querySelector("output").dataset.selected, "none");
  } finally {
    try {
      if (reactRoot) await React.act(async () => reactRoot.unmount());
    } finally {
      dom.window.close();
      for (const [name, descriptor] of previousGlobals) {
        if (descriptor === undefined) delete global[name];
        else Object.defineProperty(global, name, descriptor);
      }
    }
  }
});

function sourceCallback(source, startText, endText, hook, bindings) {
  const start = source.indexOf(startText), end = source.indexOf(endText, start);
  assert.ok(start >= 0 && end > start, `missing ${startText}`);
  let callback;
  loadSource(source.slice(start, end), {}, {
    globals: { [hook]: (fn) => { callback = fn; return fn; }, ...bindings },
  });
  return callback;
}

test("Inbox cold commit focuses its existing proxy synchronously and warm commit leaves focus to the palette", () => {
  const inbox = readSource("src/app/inbox/Inbox.tsx");
  const calls = [];
  const proxy = { value: "old", focus: (options) => { assert.deepEqual(options, { preventScroll: true }); calls.push("focus"); }, blur: () => calls.push("blur") };
  const effect = (show, loaded, active = null) => sourceCallback(
    inbox, "useLayoutEffect(() =>", "useEffect(() =>", "useLayoutEffect",
    { showCommands: { show }, HypertasksCommands: loaded, commandFocusProxy: { current: proxy }, document: { activeElement: active } },
  )();
  effect(true, undefined);
  assert.deepEqual(calls, ["focus"], "focus happens before any promise/microtask");
  effect(true, () => null);
  assert.deepEqual(calls, ["focus"], "a warm synchronous mount must not steal focus");
  effect(false, undefined, proxy);
  assert.deepEqual(calls, ["focus", "blur"]);
  assert.equal(proxy.value, "", "closing discards pending input before a later open");
});

test("loaded command input takes proxy text and selection at focus transfer, including characters typed during animation", () => {
  const dom = new JSDOM('<input id="proxy" type="search"><input id="real" type="search">');
  const proxy = dom.window.document.getElementById("proxy");
  const real = dom.window.document.getElementById("real");
  const frames = [], values = [];
  let allowFocus = false;
  const actualFocus = real.focus.bind(real);
  real.focus = () => { if (allowFocus) actualFocus(); };
  proxy.value = "z"; proxy.focus();
  const commands = readSource("src/components/Modals/commands/HTC/commands.tsx");
  const callback = sourceCallback(
    commands, "  const setInputRef = useCallback(", "  useEffect(() => {\n    if (!isMobile)", "useCallback",
    {
      inputRef: { current: null }, isMobile: true, focusProxy: { current: proxy },
      onKeyChangeRef: { current: (event) => values.push(event.target.value) },
      document: dom.window.document, requestAnimationFrame: (fn) => frames.push(fn),
    },
  );
  callback(real);
  assert.equal(dom.window.document.activeElement, proxy, "failed sheet focus retains the active keyboard input");
  proxy.value = "zoom now"; proxy.setSelectionRange(2, 6);
  allowFocus = true; frames.shift()();
  assert.equal(dom.window.document.activeElement, real);
  assert.equal(real.value, "zoom now");
  assert.equal(values.at(-1), "zoom now", "controlled search state receives every buffered character");
  assert.equal(real.selectionStart, 2); assert.equal(real.selectionEnd, 6);
  assert.equal(proxy.value, "", "successful transfer consumes the buffer");
  real.value = "edited search";
  callback(null);
  callback(real);
  assert.equal(real.value, "edited search", "remounting Search after Compose cannot restore a stale buffered query");
  callback(null);
  for (const frame of frames) frame();
  dom.window.close();
});

test("cold proxy keeps Escape and the existing platform Ctrl/Cmd+K dismissal", () => {
  const ts = require("typescript");
  const source = readSource("src/app/inbox/Inbox.tsx");
  const tree = ts.createSourceFile("Inbox.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let handlerSource;
  const visit = (node) => {
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(tree) === "input" &&
      node.attributes.properties.some((a) => a.name?.getText(tree) === "id" && a.initializer?.text === "inbox-command-focus-proxy")) {
      const attribute = node.attributes.properties.find((a) => a.name?.getText(tree) === "onKeyDown");
      handlerSource = attribute.initializer.expression.getText(tree);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree); assert.ok(handlerSource);
  const createHandler = loadSource(`module.exports = (isApple, setShowCommands) => (${handlerSource});`);
  for (const [isApple, key, ctrlKey, metaKey, closes] of [
    [false, "Escape", false, false, true], [false, "k", true, false, true],
    [true, "k", false, true, true], [false, "k", false, false, false],
    [true, "k", true, false, false],
  ]) {
    let show = true, prevented = false;
    const handler = createHandler(isApple, (update) => { show = update({ show: true }).show; });
    handler({ key, ctrlKey, metaKey, preventDefault: () => { prevented = true; } });
    assert.equal(show, !closes); assert.equal(prevented, closes);
  }
});
