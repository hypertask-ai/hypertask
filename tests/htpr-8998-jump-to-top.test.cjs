const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { act } = React;
const { createRoot } = require("react-dom/client");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const COMPONENT = "src/components/PageComponents/TaskDetail/JumpToTopButton.tsx";

function TooltipStub({ text, keyCombination }) {
  return React.createElement("span", { "data-test-tooltip": "true" }, `${text}:${keyCombination.join("+")}`);
}

async function withButton(run, { scrollerCount = 1, lastGPress } = {}) {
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

test("shows the button past 320px, click and gg scroll to top", async () => {
  await withButton(async ({ dom, scroller, scrollCalls }) => {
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

test("button stays clear of the open AI chat sidebar on desktop", async () => {
  await withButton(async ({ dom, scroller }) => {
    await act(async () => scrollTo(dom, scroller, 500));
    const button = dom.window.document.querySelector('button[aria-label="Jump to top"]');
    const classes = button.className.split(/\s+/);
    assert.ok(classes.includes("md:bottom-6"));
    assert.ok(classes.includes("md:right-[calc(var(--ht-ai-sidebar-width,0px)_+_1.5rem)]"));
  });
});

test("on phones the button sits left of Create task, level with it, and clear of Ask AI", async () => {
  const pixels = (value) => [...value.matchAll(/(\d+)px/g)].reduce((sum, [, size]) => sum + Number(size), 0);
  const { default: MobileButtons } = loadModule("src/components/Global/MobileCreateTaskButton.tsx", {
    "@/lib/state": { useSetRecoilState: () => () => {} },
    "@/store": { showCreateTaskModalAtom: {} },
    "../ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({ openAIChatInterface() {} }) },
    "next/navigation": { usePathname: () => "/detail/project-15/1" },
  });
  const { default: usePublishComposerHeight } = loadModule("src/hooks/Task Detail/usePublishComposerHeight.ts");
  const CommentBox = ({ height }) => { usePublishComposerHeight(height); return null; };
  const phoneClass = (button, prefix) => button.className.split(/\s+/).find((name) => name.startsWith(prefix));
  await withButton(async ({ dom, scroller }) => {
    const { document } = dom.window;
    const commentBox = createRoot(document.createElement("div"));
    for (const height of [74, 174]) {
      await act(async () => {
        commentBox.render(React.createElement(CommentBox, { height }));
        scrollTo(dom, scroller, 500);
      });
      const buttons = new JSDOM(renderToStaticMarkup(React.createElement(MobileButtons, { bottomOffset: height }))).window.document;
      const create = buttons.querySelector('button[aria-label="Create task"]');
      assert.deepEqual([phoneClass(create, "right-"), phoneClass(create, "w-"), phoneClass(create, "h-")], ["right-4", "w-12", "h-12"]);
      const createMiddle = pixels(/bottom:([^;"]+)/.exec(create.getAttribute("style"))[1]) + 48 / 2;
      const jump = document.querySelector('button[aria-label="Jump to top"]');
      const jumpBottom = phoneClass(jump, "bottom-").replace(/var\((--[\w-]+),0px\)/, (_, name) => document.body.style.getPropertyValue(name));
      assert.equal(pixels(jumpBottom) + 40 / 2, createMiddle, "level with Create task, also when the comment box grows");
      assert.equal(pixels(phoneClass(jump, "right-")), 16 + 48 + 12, "12px left of Create task");
    }
    await act(async () => commentBox.unmount());
    assert.equal(document.body.style.getPropertyValue("--ticket-composer-h"), "");
  });
});

test("ignores gg while typing in an input or contentEditable", async () => {
  await withButton(async ({ dom, scroller, scrollCalls }) => {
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
  await withButton(async ({ dom, scrollers, scrollCallsList }) => {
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
  await withButton(async ({ dom, scroller, scrollCalls }) => {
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
