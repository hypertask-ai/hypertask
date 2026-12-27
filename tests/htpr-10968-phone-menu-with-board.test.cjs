const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const TICKET = "/detail/project-15/31";
const nothing = { default: () => null };
const icon = () => null;

function bottomMenu(routerPath) {
  return loadModule("src/components/Global/MobileTabBar.tsx", {
    react: React,
    "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
    "next/navigation": { usePathname: () => routerPath },
    "@/hooks/General/useHydrated": { useHydrated: () => true },
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => ({}) },
    "@/lib/firstScreen/display": { projectDisplayDay: () => 1 },
    "react-icons/fa": { FaInbox: icon },
    "react-icons/ci": { CiSearch: icon },
    "lucide-react": { Calendar: icon, Sparkles: icon, SquareKanban: icon },
    "@/components/ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({ showAiChatInterface: false }) },
    "@/hooks/Homepage/useAppShellSurfaceShortcuts": { default: () => ({}) },
    "@/hooks/Inbox/useGetNotifications": { useGetNotificationCount: () => ({ data: { unseen: 0 } }) },
    "@/utils/undoActions/helperFuncs": { cn: (...parts) => parts.filter(Boolean).join(" ") },
    "./mobileDockHeight": { clearMobileDockHeight() {}, publishMobileDockHeight() {}, releaseMobileDockHeight() {} },
  }).default;
}

function topBar(routerPath) {
  return loadModule("src/components/Global/MobileTopBar.tsx", {
    react: React,
    "next/navigation": { usePathname: () => routerPath },
    "@/lib/state": { useRecoilValue: () => null },
    "@/store": {},
    "@/hooks/General/useHydrated": { useHydrated: () => true },
    "@/hooks/useFlag": { useFlag: () => false },
    "./MobileTopBarActions": nothing,
    "./MobileHeaderStrip": nothing,
    "./MobileTitleSheet": nothing,
  }).default;
}

async function show(t, Part, address) {
  const dom = new JSDOM("<main></main>", { url: `https://app.hypertask.ai${address}` });
  const names = ["window", "document", "ResizeObserver", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  Object.assign(global, { window: dom.window, document: dom.window.document, ResizeObserver: class { observe() {} disconnect() {} }, IS_REACT_ACT_ENVIRONMENT: true });
  const main = document.querySelector("main");
  const renderer = createRoot(main);
  t.after(async () => {
    await React.act(async () => renderer.unmount());
    dom.window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  });
  await React.act(async () => renderer.render(React.createElement(Part, { currentUserId: 985, currentUser: null, boardUsable: false })));
  return {
    main,
    hasMenu: () => main.querySelector("nav") !== null,
    goTo: (path) => React.act(async () => {
      window.history.pushState({}, "", path);
      window.dispatchEvent(new window.Event("cached-task-detail-navigation"));
    }),
  };
}

test("the phone's bottom menu comes back with the board, before the router names it", async (t) => {
  const { hasMenu, goTo } = await show(t, bottomMenu(TICKET), TICKET);
  assert.equal(hasMenu(), false, "a ticket has no bottom menu");
  await goTo("/project?id=15");
  assert.equal(hasMenu(), true);
});

test("the phone's bottom menu leaves with the board, before the router names the ticket", async (t) => {
  const { hasMenu, goTo } = await show(t, bottomMenu("/project"), "/project?id=15");
  assert.equal(hasMenu(), true);
  await goTo(TICKET);
  assert.equal(hasMenu(), false);
});

test("the phone's top bar names the board as soon as it is on screen", async (t) => {
  const { main, goTo } = await show(t, topBar(TICKET), TICKET);
  assert.doesNotMatch(main.textContent, /Board/);
  await goTo("/project?id=15");
  assert.match(main.textContent, /Board/);
  assert.ok(main.querySelector("header").classList.contains("fixed"));
});
