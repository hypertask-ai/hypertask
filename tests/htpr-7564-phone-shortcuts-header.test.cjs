const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { compile } = require("@tailwindcss/node");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const componentPath = "src/components/sidebars/keyboardShortcuts.tsx";
const keys = loadModule("src/lib/flags/keys.ts");
const shortcuts = loadModule("src/lib/constants/shortcuts.ts");
const phoneLayer = "max-sm:!z-toast";

function render() {
  const BackDrop = loadModule("src/components/sidebars/BackDropContainer.tsx", {
    "@/utils/undoActions/helperFuncs": { cn: (...parts) => parts.filter(Boolean).join(" ") },
  }).default;
  const Component = loadModule(componentPath, {
    "lucide-react": require("lucide-react"),
    "@/lib/flags/keys": keys,
    "@/lib/keyboard/sidebarChatTyping": { shortcutsPanelRight: () => undefined },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/state": { useRecoilValue: () => false, useRecoilState: () => [true, () => {}] },
    "@/store": { appShellRailAtom: {}, showShortcutsAtom: {} },
    "./BackDropContainer": { __esModule: true, default: BackDrop },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => true },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/lib/constants/keyboard-handler": { KeyCodes: { ESCAPE: 27 } },
    "@/lib/configs/general.config": {
      DIV_ID_CONSTANTS: { keyboardShortcuts: "shortcuts-help" },
      INPUT_ID_CONSTANTS: { KeyboardShortcuts: "shortcuts-search" },
    },
    "@/lib/constants/shortcuts": shortcuts,
  }).default;
  return renderToStaticMarkup(React.createElement(Component));
}

test("phone header fix raises the entire backdrop, not the panel trapped in its stacking context", () => {
  const document = new JSDOM(render()).window.document;
  const panel = document.getElementById("shortcuts-help");
  const backdrop = panel.parentElement;
  assert.ok(backdrop.classList.contains(phoneLayer));
  assert.equal(backdrop.style.zIndex, "300", "desktop keeps its original inline layer");
  assert.ok(panel.querySelector('[aria-label="Close keyboard shortcuts"]'));
});

test("phone layer is important to override the inline backdrop z-index and never applies on desktop", async () => {
  const compiler = await compile('@import "./src/styles/tailwind-entry.css";', { base: root, onDependency: () => {} });
  const css = compiler.build([phoneLayer]);
  assert.match(css, /@media\s*\(width\s*<\s*640px\)/);
  assert.match(css, /z-index:\s*var\(--z-toast\)\s*!important/);
  assert.doesNotMatch(css, /z-index:\s*var\(--z-toast\)\s*;/,  "no unscoped non-important layer override");
});
