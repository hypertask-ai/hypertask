const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { JSDOM } = require("jsdom");
const { renderToString } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const { shouldShowMobileBoardControls } = loadModule("src/lib/boardStartup/mobileControls.ts");
const starting = { projectRoute: true, boardUsable: false, recoveryTimedOut: false };

test("the phone buttons are there from the first picture when the server drew the board", () => {
  assert.equal(shouldShowMobileBoardControls({ ...starting, drawnByServer: true }), true);
  assert.equal(shouldShowMobileBoardControls(starting), false, "a board the browser still has to draw keeps waiting");
});

function firstPicture(...drawnByServer) {
  const atoms = ["ArchivedTaskIndexAtom", "globalNotificationFocusAtom", "InboxTaskIndexAtom", "SearchTaskIndexAtom", "showTrialModalAtom"];
  const useGlobalPathCheck = loadModule("src/hooks/General/useGlobalPathCheck.ts", {
    "@/components/ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({ closeAIChatInterface() {} }) },
    "@/store": Object.fromEntries(atoms.map((name) => [name, name])),
    "@/lib/state": { useRecoilState: () => [null, () => {}] },
    "next/navigation": { usePathname: () => "/project" },
  }).default;
  const Bar = () => (useGlobalPathCheck({ id: 985 }, ...drawnByServer).allowShowSettings ? "shortcut bar" : "nothing");
  return renderToString(React.createElement(Bar));
}

test("the desktop shortcut bar is part of the first picture when the server drew the page", () => {
  assert.equal(firstPicture(true), "shortcut bar");
  assert.equal(firstPicture(), "nothing", "other pages decide once their address is checked");
});

const General = loadModule("src/lib/configs/general.config.ts");

function topBar({ pathname, hydrated = false, currentUser = null, boardUsable = true }) {
  const Actions = loadModule("src/components/Global/MobileTopBarActions.tsx", {
    react: React,
    "@/lib/state": { useSetRecoilState: () => () => {} },
    "@/store": {},
    "@/hooks/RecoilRoot/useHypertasksRecoilStates": { default: () => ({ toggleShowCommands() {} }) },
    "@/lib/configs/general.config": General,
    "@/components/Common/UserAvatar": { default: ({ name }) => React.createElement("i", { "data-avatar": name }) },
    "@/components/Common/CommandDoorButton": { default: ({ ariaLabel }) => React.createElement("button", { "aria-label": ariaLabel }) },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/demo/guest": { isGuestUser: () => false },
  });
  const TopBar = loadModule("src/components/Global/MobileTopBar.tsx", {
    react: React,
    "next/navigation": { usePathname: () => pathname },
    "@/lib/state": { useRecoilValue: () => null },
    "@/store": {},
    "@/lib/configs/general.config": General,
    "@/hooks/General/useHydrated": { useHydrated: () => hydrated },
    "./MobileTopBarActions": Actions,
    "./PhoneTicketTopBar": { default: () => null },
    "@/hooks/useFlag": { useFlag: () => false },
    "./MobileHeaderStrip": { default: () => null },
    "./MobileTitleSheet": { default: () => null },
  }).default;
  const html = renderToString(React.createElement(TopBar, { currentUser, boardUsable }));
  return new JSDOM(html).window.document.querySelector("header");
}

test("the phone's top bar is complete before the person's details arrive", () => {
  const bar = topBar({ pathname: "/my-tasks" });
  const labels = [...bar.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));
  assert.deepEqual(labels, ["Switch board", "Commands", "Switch account"]);
  assert.equal(bar.querySelector("[data-avatar]"), null);
  const signedIn = topBar({ pathname: "/my-tasks", currentUser: { displayName: "Ada" } });
  assert.ok(signedIn.querySelector("[data-avatar='Ada']"));
  const account = (header) => header.querySelector("[aria-label='Switch account']").className;
  assert.equal(account(bar), account(signedIn), "the picture lands in space that was already there");
});

test("on a ticket the phone's top bar belongs to the page and scrolls away with it, elsewhere it stays", () => {
  const placement = (pathname) => ["absolute", "fixed"].filter((name) => topBar({ pathname }).classList.contains(name));
  assert.deepEqual(placement("/detail/project-7049/6283"), ["absolute"]);
  assert.deepEqual(placement("/my-tasks"), ["fixed"]);
  assert.deepEqual(placement("/project"), ["fixed"]);
});

test("the phone's top bar never names a page it is not on", () => {
  const title = (pathname) => topBar({ pathname }).querySelector("span")?.textContent;
  assert.equal(title("/my-tasks"), "");
  assert.equal(title("/detail/project-7049/6283"), "");
  assert.equal(title("/search"), "Search");
  assert.equal(title("/project"), "Board");
});

test("the phone's bottom bar shows the reader's own day once the page is live", async (t) => {
  const pick = (hydrated, day) => {
    const icon = () => null;
    return loadModule("src/components/Global/MobileTabBar.tsx", {
      react: { ...React, useEffect() {}, useState: () => [day, () => {}] },
      "next/link": { default: ({ href, children }) => React.createElement("a", { href }, children) },
      "next/navigation": { usePathname: () => "/my-tasks" },
      "@/hooks/General/useHydrated": { useHydrated: () => hydrated },
      "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
      "@/lib/firstScreen/display": { projectDisplayDay: () => day },
      "react-icons/fa": { FaInbox: icon },
      "react-icons/ci": { CiSearch: icon },
      "lucide-react": { Calendar: icon, Sparkles: icon, SquareKanban: icon },
      "@/components/ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({ showAiChatInterface: false }) },
      "@/hooks/Homepage/useAppShellSurfaceShortcuts": { default: () => ({}) },
      "@/hooks/Inbox/useGetNotifications": { useGetNotificationCount: () => ({ data: { unseen: 0 } }) },
      "@/utils/undoActions/helperFuncs": { cn: (...parts) => parts.filter(Boolean).join(" ") },
      "./mobileShellVisibility": loadModule("src/components/Global/mobileShellVisibility.ts"),
      "./mobileDockHeight": {},
    }).default;
  };
  const Server = pick(false, 25);
  const live = [pick(false, 26), pick(true, 26)];
  const dom = new JSDOM(`<main>${renderToString(React.createElement(Server, { currentUserId: 985 }))}</main>`);
  const main = dom.window.document.querySelector("main");
  assert.match(main.textContent, /Board25Calendar/);
  const previous = { window: global.window, document: global.document, act: global.IS_REACT_ACT_ENVIRONMENT };
  Object.assign(global, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  t.after(() => Object.assign(global, { window: previous.window, document: previous.document, IS_REACT_ACT_ENVIRONMENT: previous.act }));
  const { hydrateRoot } = require("react-dom/client");
  let goLive;
  const Page = () => {
    const [step, setStep] = React.useState(0);
    goLive = () => setStep(1);
    return live[step]({ currentUserId: 985 });
  };
  await React.act(async () => { hydrateRoot(main, React.createElement(Page)); });
  await React.act(async () => goLive());
  assert.match(main.textContent, /Board26Calendar/);
});
