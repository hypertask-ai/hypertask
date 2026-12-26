const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const h = React.createElement;
const noop = () => null;
const { cn } = loadModule("src/utils/undoActions/helperFuncs.ts", {
  "@/lib/http": {},
  "@/utils/http": {},
});
const bootstrap = fs.readFileSync(require.resolve("bootstrap/dist/css/bootstrap.min.css"), "utf8");
const lockedColors = new Set(
  [...bootstrap.matchAll(/\.((?:text|bg)-[a-z-]+)\{([^}]*)\}/g)]
    .filter(([, , body]) => /(?:^|;)(?:color|background-color):[^;]*!important/.test(body))
    .map(([, name]) => name),
);

function chatOpeners(pathname, panels) {
  const { default: Layout } = loadModule("src/components/AI_CHAT/AI_Chat_Closed_Layout.tsx", {
    "next/navigation": { usePathname: () => pathname },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/components/Common/Tooltip": { default: noop },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/utils/undoActions/helperFuncs": { cn },
  });
  const html = renderToStaticMarkup(h(Layout, { onOpenAIChat: noop, panels }, h("main", null, "Page")));
  const { document } = new JSDOM(html).window;
  assert.equal(document.querySelector("main").textContent, "Page");
  return document.querySelectorAll('[aria-label="Open AI chat"]').length;
}

const mountedPanels = h("button", { "aria-label": "Open AI chat" });

for (const [state, panels] of [["not loaded", undefined], ["already loaded", mountedPanels]]) {
  test(`login shows no AI chat arrow when the chat is ${state}`, () => {
    assert.equal(chatOpeners("/login", panels), 0);
    assert.equal(chatOpeners("/login/agent", panels), 0);
    assert.equal(chatOpeners("/project", panels), 1);
  });
}

function googleButton(boatDevModel) {
  const { LoginMiddle } = loadModule("src/app/login/LoginMiddle.tsx", {
    "@/utils/undoActions/helperFuncs": { cn },
    "@/hooks/General/useAuth": { useAuth: () => ({}) },
    "@/hooks/MultiPages/useFunnelCookies": { default: () => ({}) },
    "@/lib/configs/auth.config": { default: {} },
    "@/lib/auth/betterAuthClient": { authClient: {} },
    "./EmailAuth": { default: noop },
    "next/link": { default: noop },
    "next/navigation": { useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
  });
  const html = renderToStaticMarkup(h(LoginMiddle, { serifClassName: "", boatDevModel }));
  return new JSDOM(html).window.document.querySelector("#login-button");
}

for (const [layout, boatDevModel, text, background] of [
  ["split", true, "!text-white-black", "!bg-cardBackground"],
  ["default", false, "!text-[#0e0e0e]", "!bg-white"],
]) {
  test(`${layout} login keeps its Google button colors clear of Bootstrap's locked colors`, () => {
    assert.ok(lockedColors.has("text-black"));
    const button = googleButton(boatDevModel);
    assert.match(button.textContent, /Continue with Google/);
    const classes = [button, button.querySelector("span")].flatMap((node) => [...node.classList]);
    assert.ok(classes.includes(text));
    assert.ok(classes.includes(background));
    assert.deepEqual(classes.filter((name) => lockedColors.has(name)), []);
  });
}
