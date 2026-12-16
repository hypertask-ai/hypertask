const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { act } = React;
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const FLAG = "htpr-8998-jump-to-top";
const COMPONENT = "src/components/PageComponents/TaskDetail/JumpToTopButton.tsx";

function TooltipStub({ text, keyCombination }) {
  return React.createElement("span", { "data-test-tooltip": "true" }, `${text}:${keyCombination.join("+")}`);
}

async function withButton(enabled, run, { scrollerCount = 1, lastGPress } = {}) {
  const resolved = await stubFlags({ [FLAG]: enabled }).isFeatureEnabled(FLAG, 985);
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="root"></div></body></html>',
    { url: "https://app.hypertask.ai/detail/project-15/1", pretendToBeVisual: true },
  );
  const previous = {
    window: global.window,
    document: global.document,
    actEnvironment: global.IS_REACT_ACT_ENVIRONMENT,
  };
  global.window = dom.window;
  global.document = dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const scrollers = Array.from({ length: scrollerCount }, () => {
    const element = dom.window.document.createElement("div");
    dom.window.document.body.append(element);
    return element;
  });
  const scrollCallsList = scrollers.map(() => []);
  scrollers.forEach((element, index) => {
    element.scrollTo = (options) => {
      scrollCallsList[index].push(options);
      element.scrollTop = options.top;
    };
  });
  const scroller = scrollers[0];
  const scrollCalls = scrollCallsList[0];
  dom.window.scrollTo = (options) => scrollCalls.push(options);
  dom.window.matchMedia = (query) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  });
  const root = createRoot(dom.window.document.getElementById("root"));
  const JumpToTopButton = loadModule(COMPONENT, {
    react: React,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "@/hooks/useFlag": {
      useFlag: (key) => {
        if (key !== FLAG) throw new Error(`unexpected flag ${key}`);
        return resolved;
      },
    },
    "@/components/Common/Tooltip": { default: TooltipStub },
    "lucide-react": { ArrowUp: () => React.createElement("svg", { "data-arrow-up": "true" }) },
  }).default;
  try {
    await act(async () => {
      root.render(React.createElement(React.Fragment, null, scrollers.map((element, index) =>
        React.createElement(JumpToTopButton, { key: index, scrollElementRef: { current: element }, lastGPress }),
      )));
    });
    await run({ dom, scroller, scrollers, scrollCalls, scrollCallsList });
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    if (previous.window === undefined) delete global.window;
    else global.window = previous.window;
    if (previous.document === undefined) delete global.document;
    else global.document = previous.document;
    if (previous.actEnvironment === undefined) delete global.IS_REACT_ACT_ENVIRONMENT;
    else global.IS_REACT_ACT_ENVIRONMENT = previous.actEnvironment;
  }
}

function scrollTo(dom, scroller, top) {
  scroller.scrollTop = top;
  scroller.dispatchEvent(new dom.window.Event("scroll"));
}

function pressG(dom, target) {
  target.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "g", code: "KeyG", keyCode: 71, bubbles: true, cancelable: true }));
}

function pressC(dom, target) {
  target.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "c", code: "KeyC", keyCode: 67, bubbles: true, cancelable: true }));
}

test("jump-to-top flag is registered as an Owner and QA feature", async () => {
  const definition = loadModule("src/lib/flags/definitions/htpr-8998-jump-to-top.ts").default;
  assert.deepEqual(
    [definition.key, definition.kind, definition.defaultMode, definition.shippedOn],
    [FLAG, "feature", "OWNER_AND_QA", "2026-12-15"],
  );
  assert.equal(await stubFlags({ [FLAG]: true }).isFeatureEnabled(FLAG, 985), true);
  assert.equal(await stubFlags({ [FLAG]: false }).isFeatureEnabled(FLAG, 985), false);
});

test("flag on shows the button past 320px, click and gg scroll to top", async () => {
  await withButton(true, async ({ dom, scroller, scrollCalls }) => {
    const container = dom.window.document.getElementById("root");
    assert.equal(container.querySelector('button[aria-label="Jump to top"]'), null);
    await act(async () => scrollTo(dom, scroller, 321));
    const button = container.querySelector('button[aria-label="Jump to top"]');
    assert.ok(button, "button appears past the threshold");
    assert.equal(button.getAttribute("type"), "button");
    const tooltip = button.querySelector('[data-test-tooltip="true"]');
    assert.equal(tooltip?.textContent, "Jump to top:G+G");
    await act(async () => {
      button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(scrollCalls.at(-1), { top: 0, behavior: "smooth" });
    assert.equal(scroller.scrollTop, 0);
    await act(async () => scrollTo(dom, scroller, 400));
    scrollCalls.length = 0;
    pressG(dom, dom.window.document.body);
    pressG(dom, dom.window.document.body);
    assert.deepEqual(scrollCalls.at(-1), { top: 0, behavior: "smooth" });
  });
});

test("button stays clear of the open AI chat sidebar on desktop and keeps the mobile corner", async () => {
  await withButton(true, async ({ dom, scroller }) => {
    await act(async () => scrollTo(dom, scroller, 500));
    const button = dom.window.document.querySelector('button[aria-label="Jump to top"]');
    const classes = button.className.split(/\s+/);
    assert.ok(classes.includes("bottom-20"));
    assert.ok(classes.includes("right-4"));
    assert.ok(classes.includes("md:bottom-6"));
    assert.ok(classes.includes("md:right-[calc(var(--ht-ai-sidebar-width,0px)_+_1.5rem)]"));
  });
});

test("flag on ignores gg while typing in an input or contentEditable", async () => {
  await withButton(true, async ({ dom, scroller, scrollCalls }) => {
    await act(async () => scrollTo(dom, scroller, 500));
    const input = dom.window.document.createElement("input");
    const editable = dom.window.document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    dom.window.document.body.append(input, editable);
    for (const target of [input, editable]) {
      target.focus();
      pressG(dom, target);
      pressG(dom, target);
      pressG(dom, dom.window.document);
      pressG(dom, dom.window.document);
    }
    assert.deepEqual(scrollCalls, []);
  });
});

test("gg scrolls only the topmost mounted button and ignores an open dialog", async () => {
  await withButton(true, async ({ dom, scrollers, scrollCallsList }) => {
    await act(async () => scrollers.forEach((scroller) => scrollTo(dom, scroller, 500)));
    pressG(dom, dom.window.document.body);
    pressG(dom, dom.window.document.body);
    assert.deepEqual(scrollCallsList[0], []);
    assert.deepEqual(scrollCallsList[1], [{ top: 0, behavior: "smooth" }]);
    await act(async () => scrollers.forEach((scroller) => scrollTo(dom, scroller, 500)));
    const dialog = dom.window.document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dom.window.document.body.append(dialog);
    scrollCallsList.forEach((calls) => calls.length = 0);
    pressG(dom, dom.window.document.body);
    pressG(dom, dom.window.document.body);
    assert.deepEqual(scrollCallsList, [[], []]);
  }, { scrollerCount: 2 });
});

test("gg clears the shared G sequence so a following c does not open Calendar", async () => {
  const lastGPress = { current: null };
  const navigations = [];
  const { gPressHandler } = loadModule("src/app/detail/[...slug]/useTaskDetailNavigationActions.tsx", {
    "@/lib/taskDetailReads": {},
    "@/lib/api/typedClient": {},
    "@/models/model": {},
    "react-hot-toast": { default: {} },
    "@/lib/constants/TaskDetail": { descriptionContainerId: "description" },
    "@/lib/constants": { default: { gThenKeyDelay: 20 } },
  }).useTaskDetailNavigationActions(() => ({ lastGPress, navigate: (name) => navigations.push(name), focusOn: () => {}, scrollVirtualize: () => {} }));
  const { taskDetailEditingKeymap } = loadModule("src/app/detail/[...slug]/taskDetailEditingKeymap.ts", {
    "@/lib/constants": { default: { gThenKeyDelay: 20 } },
  });
  await withButton(true, async ({ dom, scroller, scrollCalls }) => {
    const context = {
      lastGPress, gPressHandler, navigate: (name) => navigations.push(name),
      currentTask: { id: 1, sectionId: 1, section: "Todo" }, toggleCreateTaskGlobally: () => {},
    };
    dom.window.document.addEventListener("keydown", (event) => {
      for (const action of taskDetailEditingKeymap(context, event, false)) {
        if (!action.matches()) continue;
        const result = action.run();
        if (result?.stop) return;
      }
    });
    await act(async () => scrollTo(dom, scroller, 500));
    pressG(dom, dom.window.document.body);
    assert.notEqual(lastGPress.current, null);
    pressG(dom, dom.window.document.body);
    assert.deepEqual(scrollCalls.at(-1), { top: 0, behavior: "smooth" });
    assert.equal(lastGPress.current, null);
    pressC(dom, dom.window.document.body);
    assert.deepEqual(navigations, []);
  }, { lastGPress });
});

test("flag off renders nothing and ignores gg", async () => {
  await withButton(false, async ({ dom, scroller, scrollCalls }) => {
    const container = dom.window.document.getElementById("root");
    await act(async () => scrollTo(dom, scroller, 500));
    assert.equal(container.querySelector('button[aria-label="Jump to top"]'), null);
    pressG(dom, dom.window.document.body);
    pressG(dom, dom.window.document.body);
    assert.deepEqual(scrollCalls, []);
  });
});
