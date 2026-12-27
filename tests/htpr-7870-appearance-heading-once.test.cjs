const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule: load } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const jiti = require("jiti")(__filename, { alias: { "@": path.join(root, "src") } });
const preferences = jiti("../src/lib/themePreferences.ts");

const render = (isMobile) => {
  const { default: Appearance } = load("src/components/Modals/Settings/AppearanceSection.tsx", {
    "@/hooks/useThemeVisibility": { useThemeVisibility: () => ({ restore: false, loaded: true }) },
    "@/lib/contexts/mobileContext": { useMobileView: () => isMobile, MobileViewContext: React.createContext(isMobile) },
    "lucide-react": { Check: () => null },
    "@/hooks/MultiPages/HTC/useDarkMode": { default: () => ({ currentTheme: "system", effectiveTheme: "light", switchToTheme() {} }) },
    "@/lib/themePreferences": preferences,
    "@/utils/undoActions/helperFuncs": { cn: (...classes) => classes.filter(Boolean).join(" ") },
  });
  return renderToStaticMarkup(React.createElement(Appearance));
};

const headings = (markup, tag) => [...markup.matchAll(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, "g"))].map((match) => match[1]);

test("HTPR-7870 desktop shows the Appearance heading once and keeps the theme list", () => {
  const markup = render(false);
  assert.deepEqual(headings(markup, "h2"), ["Appearance"]);
  assert.deepEqual(headings(markup, "h3"), []);
  assert.match(markup, /Follow system|Light/);
});

test("HTPR-7870 phone keeps the card label because the page heading is hidden there", () => {
  const markup = render(true);
  assert.deepEqual(headings(markup, "h2"), []);
  assert.deepEqual(headings(markup, "h3"), ["Appearance"]);
});
