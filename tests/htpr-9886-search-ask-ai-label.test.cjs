const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { JSDOM } = require("jsdom");
const { createJiti } = require("jiti");
const { stubModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const noop = () => {};
const tokens = (className) => new Set(String(className ?? "").split(/\s+/).filter(Boolean));
const purple = (className) => [...tokens(className)].some((token) => /purple/i.test(token));

test("search Ask AI row label uses a neutral theme token", async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://example.test/search" });
  const previous = ["window", "document", "navigator", "HTMLElement", "IS_REACT_ACT_ENVIRONMENT", "fetch"].map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]);
  Object.assign(global, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async () => ({ ok: true, json: async () => ({ candidates: [] }) }),
  });
  Object.defineProperty(global, "navigator", { configurable: true, value: dom.window.navigator });
  dom.window.HTMLElement.prototype.attachEvent = () => {};
  dom.window.HTMLElement.prototype.detachEvent = () => {};
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  let reactRoot;
  try {
    stubModule(t, "src/hooks/useFlag.tsx", { useFlag: () => false });
    stubModule(t, "src/lib/configs/search.config.ts", { searchConfig: { elementIds: { input: { id: "search-input", placeholder: "Search" } } } });
    stubModule(t, "src/utils/undoActions/helperFuncs.ts", { cn: (...values) => values.filter(Boolean).join(" ") });
    const SearchChipsInput = createJiti(__filename, { alias: { "@": path.join(root, "src") }, interopDefault: true, jsx: true })(path.join(root, "src/app/search/SearchChipsInput.tsx")).default;
    const Harness = () => {
      const [value, onChange] = React.useState("");
      return React.createElement(SearchChipsInput, { value, onChange, onRun: noop, boardId: 15, inputRef: React.useRef(null), layoutEnabled: true });
    };
    reactRoot = require("react-dom/client").createRoot(document.getElementById("root"));
    await React.act(async () => reactRoot.render(React.createElement(Harness)));
    const input = document.getElementById("search-input");
    await React.act(async () => input.focus());
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(input, "is:");
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 230)); });
    const label = [...document.querySelectorAll('[role="option"] span')].find((span) => span.textContent === "Ask AI");
    assert.ok(label, "typing is: offers the Ask AI row");
    assert.equal(purple(label.className), false, `Ask AI must not use purple, got ${label.className}`);
    assert.ok(tokens(label.className).has("text-text-light-gray"), `Ask AI uses a neutral label token, got ${label.className}`);
  } finally {
    if (reactRoot) await React.act(async () => reactRoot.unmount());
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
    dom.window.close();
  }
});
