const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const sass = require("sass");
const ts = require("typescript");
const { loadModule, root } = require("./helpers/loadModule.cjs");

function stylesOfEveryPage() {
  const layout = path.join(root, "src/app/layout.tsx");
  const { importedFiles } = ts.preProcessFile(fs.readFileSync(layout, "utf8"));
  return importedFiles.map(({ fileName }) => fileName).filter((name) => name.endsWith(".scss") && !name.endsWith("globals.scss"))
    .map((name) => `<style>${sass.compile(name.replace("@/", `${root}/src/`)).css}</style>`).join("");
}

test("chat messages and the message box have their final text size as soon as they are drawn", () => {
  const { window } = new JSDOM(`${stylesOfEveryPage()}
    <div data-chat-content-container><div data-chat-content-html><p>Answer</p></div></div>
    <div class="aiChatInput"><div class="editorContainer"><p>Ask anything</p></div></div>`);
  const styleOf = (selector) => window.getComputedStyle(window.document.querySelector(selector));
  assert.equal(styleOf("[data-chat-content-html]").fontSize, "14px");
  assert.equal(styleOf("[data-chat-content-html] p").marginBottom, "8px");
  assert.equal(styleOf(".editorContainer p").fontSize, "14px");
  window.close();
});

test("phone search suggestions keep the same gap to the search field before and after they are placed", () => {
  const phone = React.createContext(true);
  const Search = loadModule("src/app/search/SearchChipsInput.tsx", {
    "@/lib/contexts/mobileContext": { MobileViewContext: phone },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/configs/search.config": { searchConfig: { elementIds: { input: { id: "search-input", placeholder: "Search" } } } },
  }).default;
  const panel = (mobile) => {
    const search = React.createElement(Search, { value: "", onChange() {}, onRun() {}, boardId: 7, inputRef: { current: null }, layoutEnabled: true });
    const { document } = new JSDOM(renderToString(React.createElement(phone.Provider, { value: mobile }, search))).window;
    return document.querySelector("[data-search-layout]").classList;
  };
  const SIXTEEN_PIXELS = "mt-3";
  const { mobileSearchPickerBounds } = loadModule("src/lib/search/mobile.ts");
  assert.equal(mobileSearchPickerBounds(0, 844, 136).top - 136, 16);
  assert.ok(panel(true).contains(SIXTEEN_PIXELS));
  assert.ok(panel(false).contains("mt-4"));
});
