const assert = require("node:assert/strict");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const { FAVORITE_BOARD_DOUBLE_TAP_MS, readFavoriteBoardTap } = loadModule("src/lib/keyboard/favoriteBoardTap.ts");

const kindsOf = (taps) => {
  let previous = null;
  return taps.map(([digit, at, repeat = false]) => {
    const { kind, tap } = readFavoriteBoardTap(previous, { digit, at, repeat });
    previous = tap;
    return kind;
  });
};

test("one tap restores the last view", () => {
  assert.deepEqual(kindsOf([[1, 0]]), ["single"]);
});

for (const digit of digits) {
  test(`two quick taps of ${digit} ask for the first view`, () => {
    assert.deepEqual(kindsOf([[digit, 0], [digit, 200]]), ["single", "double"]);
  });
}

test("holding the key never counts as a second tap", () => {
  assert.deepEqual(kindsOf([[1, 0], [1, 30, true], [1, 60, true]]), ["single", "repeat", "repeat"]);
});

test("a different digit starts over", () => {
  assert.deepEqual(kindsOf([[1, 0], [2, 100], [1, 200]]), ["single", "single", "single"]);
});

test("a tap after the window starts over", () => {
  const late = FAVORITE_BOARD_DOUBLE_TAP_MS + 1;
  assert.deepEqual(kindsOf([[1, 0], [1, late], [1, late + 100]]), ["single", "single", "double"]);
});

test("a third quick tap keeps asking for the first view", () => {
  assert.deepEqual(kindsOf([[1, 0], [1, 150], [1, 300]]), ["single", "double", "double"]);
});

function mountShortcut(overrides = {}) {
  const dom = new JSDOM("<body></body>");
  const { document, KeyboardEvent } = dom.window;
  const requests = [];
  const boardSwitches = [];
  const isApple = overrides.isApple ?? false;
  const { useFavoriteBoardDoubleTap } = loadModule("src/hooks/General/useFavoriteBoardDoubleTap.ts", {
    react: { useEffect: (run) => run(), useRef: (current) => ({ current }) },
    "@/lib/state": { useSetRecoilState: () => (request) => requests.push(request?.projectId ?? null) },
    "@/store": { firstViewRequestAtom: {} },
  }, { globals: { document, Element: dom.window.Element, Node: dom.window.Node } });
  useFavoriteBoardDoubleTap({
    favorites: digits.map((index) => ({ index, projectId: index * 100 })),
    isApple, pathname: "/project", blocked: false, ...overrides,
  });
  for (let listener = 0; listener < 3; listener++) {
    document.addEventListener("keydown", (event) => boardSwitches.push(event.code));
  }
  const press = (digit, at, repeat = false) => {
    const event = new KeyboardEvent("keydown", {
      code: `Digit${digit}`, altKey: !isApple, ctrlKey: isApple, repeat, bubbles: true, cancelable: true,
    });
    Object.defineProperty(event, "timeStamp", { value: at });
    document.body.dispatchEvent(event);
  };
  return { press, requests, boardSwitches };
}

for (const isApple of [false, true]) {
  test(`several board listeners see one press once (${isApple ? "Ctrl on Mac" : "Alt"})`, () => {
    for (const digit of digits) {
      const { press, requests, boardSwitches } = mountShortcut({ isApple });
      press(digit, 0);
      assert.deepEqual(requests, [null]);
      assert.equal(boardSwitches.length, 3);
      press(digit, 200);
      press(digit, 230, true);
      assert.deepEqual(requests, [null, digit * 100]);
      assert.equal(boardSwitches.length, 3, "the second tap must not reopen the last view");
    }
  });
}

test("double tap works away from the board and stays off behind a blocking dialog", () => {
  for (const pathname of ["/inbox", "/detail/project-15/1", "/calendar"]) {
    const { press, requests } = mountShortcut({ pathname });
    press(4, 0);
    press(4, 200);
    assert.deepEqual(requests, [null, 400]);
  }
  const blocked = mountShortcut({ blocked: true });
  blocked.press(4, 0);
  blocked.press(4, 200);
  assert.deepEqual(blocked.requests, []);
});

function openBoard({ activeViewId, projectId = 100, expiresIn = 1000, allViews = [] }) {
  const { document } = new JSDOM("<body></body>").window;
  const opened = [];
  const cleared = [];
  const atoms = { firstViewRequestAtom: "request", showCommandsAtom: "commands", activeBuiltinViewsAtom: "builtin" };
  const values = { commands: {}, builtin: {} };
  const views = [{ id: "all" }, { id: "bugs" }, { id: "done" }];
  const { default: useViewCyclingShortcuts } = loadModule("src/hooks/Homepage/Views/useViewCyclingShortcuts.ts", {
    react: { useEffect: (run) => run(), useRef: (current) => ({ current }), useContext: () => false },
    "@/lib/state": {
      useRecoilValue: (atom) => values[atom],
      useRecoilState: () => [{ projectId: 100, expiresAt: Date.now() + expiresIn }, (next) => cleared.push(next)],
    },
    "@/store": atoms,
    "@/lib/errors/userError": { notifyError: () => {} },
    "@/utils/helperFunctions/helperFunctions": { returnIfModalOrInputActive: () => false },
    "@/lib/contexts/mobileContext": { MobileViewContext: {} },
    "@/lib/constants/builtinViews": { getActiveBoardViewId: () => activeViewId, getHiddenOpenViewToLeave: () => undefined },
    "./useRenderedViews": { default: () => ({ renderedViews: views, orderedViews: views }) },
    "./useKanbanViews": { default: () => ({ switchViewHandler: async (view) => { opened.push(view.id); } }) },
  }, { globals: { document } });
  useViewCyclingShortcuts({ id: projectId, project_view: { allViews } });
  return { opened, cleared };
}

test("the requested board opens its leftmost tab through the view bar handler", () => {
  assert.deepEqual(openBoard({ activeViewId: "done" }), { opened: ["all"], cleared: [null] });
});

test("the request waits for its own board and loaded views", () => {
  assert.deepEqual(openBoard({ activeViewId: "done", projectId: 200 }), { opened: [], cleared: [] });
  assert.deepEqual(openBoard({ activeViewId: "done", allViews: null }), { opened: [], cleared: [] });
});

test("an open first view or an expired request switches nothing", () => {
  assert.deepEqual(openBoard({ activeViewId: "all" }), { opened: [], cleared: [null] });
  assert.deepEqual(openBoard({ activeViewId: "done", expiresIn: -1 }), { opened: [], cleared: [null] });
});
