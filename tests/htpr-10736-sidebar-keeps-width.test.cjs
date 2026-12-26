const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const ts = require("typescript");
const { JSDOM } = require("jsdom");
const { hydrateRoot } = require("react-dom/client");
const { renderToString } = require("react-dom/server");
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const { loader, root } = require("./helpers/htpr-7260-ui.cjs");

const noop = () => {};

const bootScript = () => {
  const layout = ts.createSourceFile("layout.tsx", fs.readFileSync(path.join(root, "src/app/layout.tsx"), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let script;
  const visit = (node) => {
    if (ts.isStringLiteral(node) && node.text.includes("appShellRailExpanded")) script = node.text;
    ts.forEachChild(node, visit);
  };
  visit(layout);
  return script;
};

const boot = (saved, html = "") => {
  const dom = new JSDOM(`<div id="root">${html}</div>`, { url: "https://app.hypertask.ai/my-tasks", runScripts: "outside-only" });
  dom.window.localStorage.setItem("recoil-persist", JSON.stringify(saved));
  dom.window.eval(bootScript());
  return dom;
};

const sidebar = (saved) => {
  const useSaved = (value, fallback) => React.useSyncExternalStore(() => noop, () => value, () => fallback);
  const Rail = loader({
    "next/link": { default: "a" },
    "next/navigation": { usePathname: () => "/my-tasks", useRouter: () => ({}) },
    "@/components/ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({}) },
    "@/components/Common/Tooltip": { default: () => null },
    "./SearchFilterIcon": { default: () => null },
    "@/store": { appShellRailExpandedAtom: "expanded" },
    "@/lib/state": {
      useRecoilState: (atom) => [useSaved(atom === "expanded" && saved, false), noop],
      useRecoilValue: () => null,
      useSetRecoilState: () => noop,
    },
    "@/hooks/Homepage/useAppShellSurfaceShortcuts": { default: () => ({}), RAIL_TOGGLE_KEY: "0" },
    "@/hooks/MultiPages/Sidebar/useGetAnnouncements": { useGetAnnouncements: () => ({}) },
    "@/hooks/General/useGetUserPreferences": { useGetUserPreferences: () => ({}) },
    "@/hooks/General/useLeftSidebarHidden": { useLeftSidebarHidden: () => ({ hidden: false }) },
    "@/lib/demo/isGuestClient": { isGuestCookieUser: () => false },
    "@/components/Modals/Settings/settingsNavigation": { useSettingsNavigation: () => ({}) },
    "@/store/currentPageActions": {},
    "@/hooks/useFlag": { useFlag: () => false },
    "@/hooks/Inbox/useGetNotifications": {},
  })("src/components/PageComponents/Kanban/HeaderComponents/AppShellRail.tsx").default;
  return React.createElement(QueryClientProvider, { client: new QueryClient() },
    React.createElement(Rail, { variant: "global", currentUser: { id: 1, displayName: "Ada Owner", email: "ada@example.com" } }));
};

async function widthsWhileOpening(saved) {
  const element = sidebar(saved);
  const dom = boot({ appShellRailExpanded: saved }, renderToString(element));
  const names = ["window", "document", "navigator", "HTMLElement", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  for (const name of names) {
    Object.defineProperty(global, name, { configurable: true, writable: true, value: name === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[name] });
  }
  try {
    const html = dom.window.document.documentElement;
    const first = { width: html.style.getPropertyValue("--app-shell-rail-w"), marker: html.dataset.rail };
    const written = [];
    const setProperty = html.style.setProperty.bind(html.style);
    html.style.setProperty = (name, value) => {
      if (name === "--app-shell-rail-w") written.push(value);
      setProperty(name, value);
    };
    let reactRoot;
    await React.act(async () => {
      reactRoot = hydrateRoot(dom.window.document.getElementById("root"), element);
    });
    const marker = html.dataset.rail;
    await React.act(async () => reactRoot.unmount());
    return { first, written: [...new Set(written)], marker };
  } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
    dom.window.close();
  }
}

test("a page that opens with the wide sidebar never writes the narrow width", async () => {
  assert.deepEqual(await widthsWhileOpening(true), {
    first: { width: "130px", marker: "wide" },
    written: ["130px"],
    marker: undefined,
  });
});

test("a page that opens with the narrow sidebar has no wide marker", async () => {
  assert.deepEqual(await widthsWhileOpening(false), {
    first: { width: "", marker: undefined },
    written: ["48px"],
    marker: undefined,
  });
});
