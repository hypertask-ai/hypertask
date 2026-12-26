const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = () => null;
const cn = (...parts) => parts.filter(Boolean).join(" ");
const tokens = (element) => element.className.split(/\s+/).filter(Boolean);
const documentFor = (element) => new JSDOM(renderToStaticMarkup(element)).window.document;

function reservations(state) {
  const { usePageLoadReservations } = loadModule("src/hooks/General/usePageLoadReservations.ts", {
    "@/hooks/General/useKeepAiChatClosed": { useKeepAiChatClosed: () => ({ keepAiChatClosed: false, ready: true }) },
    "@/lib/state": { useRecoilValue: () => false },
    "@/store": new Proxy({}, { get: (_, key) => key }),
    "@/lib/configs/style.config": { AI_CHAT_SIDEBAR_MIN_PX: 340 },
  });
  return usePageLoadReservations({
    authenticatedUserId: 985, currentUserId: 985, showAiChatInterface: false, reserveBoardChat: false,
    aiChatAutoOpenSuppressed: false, commentComposerOpen: false, agentChatHidesMobileShell: false,
    ...state,
  });
}

function workspaceFor({ pathname, mbl, ...state }) {
  const shell = reservations({ mbl, pathname, ...state });
  const Frame = loadModule("src/components/AI_CHAT/AI_Chat_Closed_Layout.tsx", {
    "@/lib/flags/definitions/htpr-7622-ai-settings": { HTPR_7622_AI_SETTINGS_FLAG: "htpr-7622-ai-settings" },
    "@/hooks/useFlag": { useFlag: () => false },
    "next/navigation": { usePathname: () => pathname },
    "lucide-react": { ChevronLeft: noop },
    "@/components/Common/Tooltip": { default: noop },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(mbl) },
    "@/utils/undoActions/helperFuncs": { cn },
  }).default;
  const document = documentFor(React.createElement(Frame, {
    mobileTopBarVisible: shell.showMobileTabBar,
    mobileTabBarVisible: shell.showMobileBottomInset,
    onOpenAIChat: noop,
  }, React.createElement("div", { "data-page": true })));
  return { shell, workspace: document.querySelector("[data-ai-workspace]") };
}

test("a desktop server render already carries the phone-width shell insets on app routes", () => {
  for (const pathname of ["/all-tasks", "/starred", "/inbox", "/drafts", "/pages", "/agents", "/reminders", "/report"]) {
    const desktop = workspaceFor({ pathname, mbl: false });
    const phone = workspaceFor({ pathname, mbl: true });
    assert.deepEqual(tokens(desktop.workspace), tokens(phone.workspace), pathname);
    for (const token of ["mobile-tab-bar-content", "max-md:pt-[var(--mobile-top-bar-h)]", "max-md:pb-[var(--mobile-dock-h,calc(65px+env(safe-area-inset-bottom,0px)))]"]) {
      assert.ok(tokens(desktop.workspace).includes(token), `${pathname} ${token}`);
    }
    assert.equal(desktop.shell.showMobileShellPath, false, `${pathname} mounts no phone chrome on desktop`);
    assert.equal(phone.shell.showMobileShellPath, true, pathname);
  }
});

test("the shell insets never apply at desktop widths", () => {
  const { workspace } = workspaceFor({ pathname: "/all-tasks", mbl: false });
  for (const token of tokens(workspace)) {
    assert.doesNotMatch(token, /^(?:pt|pb)-\[var\(--mobile-/, token);
  }
});

test("signed-out and shell-less routes gain no inset on any device", () => {
  for (const mbl of [false, true]) {
    assert.equal(workspaceFor({ pathname: "/all-tasks", mbl, authenticatedUserId: null, currentUserId: undefined })
      .workspace.className.includes("mobile-tab-bar-content"), false);
    assert.equal(workspaceFor({ pathname: "/login", mbl }).workspace.className.includes("mobile-tab-bar-content"), false);
  }
  const ticketPage = workspaceFor({ pathname: "/page/cmur49hls000005qktwd6geui", mbl: false });
  assert.equal(ticketPage.shell.showMobileBottomInset, false);
  assert.equal(tokens(ticketPage.workspace).includes("max-md:pb-[var(--mobile-dock-h,calc(65px+env(safe-area-inset-bottom,0px)))]"), false);
});

function settingsMarkup({ mbl, section }) {
  const SettingsShell = loadModule("src/components/Modals/Settings/SettingsShell.tsx", {
    "@/lib/flags/definitions/htpr-7622-ai-settings": { HTPR_7622_AI_SETTINGS_FLAG: "htpr-7622-ai-settings" },
    "@/lib/flags/definitions/htpr-7515-connect-github-per-board": { HTPR_7515_CONNECT_GITHUB_PER_BOARD_FLAG: "htpr-7515" },
    "@/lib/ai/settings/catalog": { settingsScopeFromPath: () => null },
    "@/lib/ai/settings/client": { subscribeAiSettingsEvents: () => noop },
    "@/hooks/useFlag": { useFlag: () => true, useFlagReady: () => true },
    "next/dynamic": { default: () => () => null },
    "next/navigation": {
      useRouter: () => ({ replace: noop, push: noop }),
      usePathname: () => (section ? `/settings/${section}` : "/settings"),
      useSearchParams: () => new URLSearchParams(),
    },
    "lucide-react": { ArrowLeft: noop, LogOut: noop, Mail: noop, MessageSquare: noop, Search: noop },
    "@/components/Common/Tooltip": { default: noop },
    "@/components/Common/AIWriterButton": { default: ({ className }) => React.createElement("button", { "data-ai-writer": "", className }) },
    "@/hooks/General/useUIStateManager": { useUIStateManager: () => ({ open: noop, close: noop }) },
    "@/lib/configs/general.config": { MOBILE_TARGET: "min-h-11 min-w-11" },
    "@/hooks/MultiPages/HTC/useSignout": { useSignout: () => ({ handleHardReset: noop }) },
    "@/lib/contexts/mobileContext": { useMobileView: () => mbl },
    "@/lib/contexts/Sidebars/SidebarProvider": { SidebarContextProvider: ({ children }) => children },
    "@/store": new Proxy({}, { get: (_, key) => key }),
    "@/lib/state": {
      useRecoilValue: (atom) => (atom === "currentUserAtom" ? { id: 985 } : { show: false }),
      useRecoilState: () => [null, noop],
      useSetRecoilState: () => noop,
    },
    "@/utils/undoActions/helperFuncs": { cn },
    "@/hooks/General/useGetUserPreferences": { useGetUserPreferences: () => ({ data: undefined, isFetched: false }) },
    "@/hooks/MultiPages/Sidebar/useGetAnnouncements": { useGetAnnouncements: () => ({ data: [] }) },
    "./SettingsBoardPicker": { default: noop },
    "./SettingsTeamPicker": { default: () => React.createElement("div", { "data-team-picker": "" }) },
    "./useSettingsTeam": { useSettingsTeam: () => ({ billing: null }) },
    "@/lib/clientCookies": { parseClientCookies: () => ({}) },
    "@/lib/demo/isGuestClient": { isGuestCookieUser: () => false },
    "@tanstack/react-query": { useQueryClient: () => ({}) },
    "@/lib/errors/userError": { notifyError: noop },
    "@/lib/searchArchive": { boardContextFromPath: () => null },
    "@/utils/api/global/apiHelpers/getAllProjectsMinimal": { getAllProjectsMinimal: async () => [] },
  }).default;
  return documentFor(React.createElement(SettingsShell, { section }));
}

const mobileScopeTabs = (document) => document.querySelector('[role="tablist"][aria-label="Settings scopes"]:not(.flex-1)');

test("a desktop server render of settings already has the phone-width layout", () => {
  const document = settingsMarkup({ mbl: false });
  const frame = document.body.firstElementChild;
  assert.ok(tokens(frame).includes("flex-col") && tokens(frame).includes("md:flex-row"));
  assert.equal(tokens(frame).includes("flex-row"), false);
  const aside = document.querySelector("aside");
  for (const token of ["w-full", "md:w-[250px]", "md:border-r"]) assert.ok(tokens(aside).includes(token), token);
  assert.equal(tokens(aside).includes("max-md:hidden"), false, "the settings list shows on narrow screens");
  const tabs = mobileScopeTabs(document);
  assert.ok(tabs, "phone scope tabs are in the first paint");
  assert.ok(tokens(tabs.parentElement).includes("md:hidden"));
  assert.ok(aside.compareDocumentPosition(tabs) & 16, "the scope tabs sit inside the settings list");
  assert.ok(tokens(document.querySelector("[data-ai-writer]")).includes("md:hidden"));
  assert.ok(tokens(document.querySelector("main")).includes("max-md:hidden"), "the section pane waits for a pick on narrow screens");
  assert.ok(document.querySelector("nav button").className.includes("max-md:py-3"));
});

test("a picked settings section swaps panes by width, not by device", () => {
  const document = settingsMarkup({ mbl: false, section: "general" });
  assert.ok(tokens(document.querySelector("aside")).includes("max-md:hidden"));
  const main = document.querySelector("main");
  assert.equal(tokens(main).includes("max-md:hidden"), false);
  const back = main.querySelector('[aria-label="Back to settings"]');
  assert.ok(back, "the phone back header is in the first paint");
  assert.ok(tokens(back.parentElement).includes("md:hidden"));
  const desktopTabs = main.querySelector('[role="tablist"].flex-1');
  assert.ok(tokens(desktopTabs.parentElement.parentElement).includes("max-md:hidden"));
});

test("phones still mount only the pane they show", () => {
  const list = settingsMarkup({ mbl: true });
  assert.ok(list.querySelector("aside"));
  assert.equal(list.querySelector("main"), null);
  const section = settingsMarkup({ mbl: true, section: "general" });
  assert.equal(section.querySelector("aside"), null);
  assert.ok(section.querySelector('main [aria-label="Back to settings"]'));
  assert.equal(section.querySelector('main [role="tablist"].flex-1'), null, "phones skip the hidden desktop scope row");
});
