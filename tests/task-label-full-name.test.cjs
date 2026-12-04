const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { JSDOM } = require("jsdom");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const name = "ui-label-1791505618369-long-tag-name-that-exceeds-the-details-chip-width";

function load(relative, dependencies) {
  const source = fs.readFileSync(path.join(root, relative), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function("require", "exports", compiled)((key) => {
    if (key === "react" || key === "react-dom" || key === "react/jsx-runtime") return require(key);
    assert.ok(key in dependencies, `Unexpected dependency: ${key}`);
    return dependencies[key];
  }, exports);
  return exports.default;
}

test("the full task tag name is readable on hover", async (t) => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>");
  const saved = new Map();
  let reactRoot;
  try {
    for (const [key, value] of Object.entries({
      window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
      Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true,
    })) {
      saved.set(key, Object.getOwnPropertyDescriptor(global, key));
      Object.defineProperty(global, key, { configurable: true, writable: true, value });
    }
    const dependencies = {
      "@/hooks/useFlag": { useFlag: () => false },
      "@/lib/flags/keys": {},
    };
    const Portal = load("src/components/Common/TooltipPortal.tsx", {});
    const Tooltip = load("src/components/Common/Tooltip.tsx", {
      ...dependencies, "./TooltipPortal": { __esModule: true, default: Portal },
      "./kbd": { __esModule: true, default: () => null },
    });
    const Wrapper = load("src/components/Labels/LabelWrapper.tsx", {
      "@/utils/undoActions/helperFuncs": { cn: (...classes) => classes.filter(Boolean).join(" ") },
    });
    const Label = load("src/components/Modals/CreateLabel/TaskLabelComponent.tsx", {
      ...dependencies, "@/components/Labels/LabelWrapper": { __esModule: true, default: Wrapper },
      "@/components/Common/Tooltip": { __esModule: true, default: Tooltip },
    });
    const container = document.getElementById("root");
    reactRoot = require("react-dom/client").createRoot(container);
    const render = async (props = {}) => React.act(async () => reactRoot.render(
      React.createElement(Label, { key: name, labelValue: name, taskDetail: true, fontSize: 13, ...props }),
    ));
    await render();
    await t.test("the complete name is readable on hover without changing the chip", async () => {
      const chip = container.firstElementChild;
      assert.equal(chip.title, "", "no native title so only one tooltip shows");
      assert.equal(chip.style.fontSize, "12px");
      assert.equal(container.querySelector("span").style.fontSize, "13px");
      assert.ok(container.querySelector("span").classList.contains("text-ellipsis"));
      await React.act(async () => chip.dispatchEvent(new window.MouseEvent("mouseenter")));
      const tooltip = document.querySelector("[data-hover-tooltip-portal]");
      assert.ok(tooltip, "the existing Tooltip must open for the chip");
      assert.equal(tooltip.textContent, name);
      assert.ok(tooltip.querySelector(".break-words"), "the full name can wrap instead of being clipped");
      await React.act(async () => chip.dispatchEvent(new window.MouseEvent("mouseleave")));
      assert.equal(document.querySelector("[data-hover-tooltip-portal]"), null);
    });
    await t.test("an updated tag name updates the tooltip", async () => {
      await render({ labelValue: "renamed-" + name });
      const chip = container.firstElementChild;
      assert.equal(chip.title, "");
      await React.act(async () => chip.dispatchEvent(new window.MouseEvent("mouseenter")));
      assert.ok(document.body.textContent.includes("renamed-" + name));
      await React.act(async () => chip.dispatchEvent(new window.MouseEvent("mouseleave")));
    });
    await t.test("non-detail chips preserve legacy output and click handling", async () => {
      let clicks = 0;
      await render({ taskDetail: false, stopPropogation: true, onClick: () => clicks++ });
      assert.equal(container.firstElementChild.title, "");
      assert.equal(container.querySelectorAll("span").length, 1);
      const event = new window.MouseEvent("click", { bubbles: true, cancelable: true });
      await React.act(async () => container.firstElementChild.dispatchEvent(event));
      assert.equal(clicks, 1);
      assert.equal(event.defaultPrevented, true);
    });
  } finally {
    if (reactRoot) await React.act(async () => reactRoot.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
    dom.window.close();
  }
});
