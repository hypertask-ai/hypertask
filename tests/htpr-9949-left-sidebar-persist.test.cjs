const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { hydrateRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = () => null;
const SavedRailState = { appShellRail: false, appShellRailExpanded: false };

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: "https://app.hypertask.ai/project?id=15",
  pretendToBeVisual: true,
});
dom.window.localStorage.setItem("recoil-persist", JSON.stringify(SavedRailState));
Object.assign(global, {
  self: dom.window,
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  Node: dom.window.Node,
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  requestAnimationFrame: (callback) => dom.window.requestAnimationFrame(callback),
  cancelAnimationFrame: (id) => dom.window.cancelAnimationFrame(id),
  IS_REACT_ACT_ENVIRONMENT: true,
});

const passThrough = ({ children }) => children;
const mocks = {
  "next/navigation": { usePathname: () => "/project", useSearchParams: () => new URLSearchParams() },
  "react-hot-toast": { Toaster: noop },
  "@tanstack/react-query-persist-client": { PersistQueryClientProvider: passThrough },
  "@/utils/queryIndexedDbPersister": { createQueryPersister: () => ({ restoreClient: async () => undefined, dispose() {} }) },
  "@/lib/firstScreen/BoardDisplayMirror": { __esModule: true, default: noop },
  "@/lib/firstScreen/boardAdoption": { adoptBoardDocument() {}, excludeBoardDocumentRestore: (client) => client },
  "@/lib/firstScreen/inboxAdoption": { adoptInboxDocument() {}, excludeInboxDocumentRestore: (client) => client },
  "@/lib/analytics/FathomSignupCompleted": { __esModule: true, default: noop },
  "@/lib/contexts/MobileViewFlagBridge": { __esModule: true, default: noop },
  "@/lib/contexts/mobileContext": { __esModule: true, default: passThrough, MobileViewProvider: passThrough, MobileViewContext: React.createContext(false) },
  "@/lib/auth/ticketAccountSwitchSlot": { TicketAccountSwitchSlot: noop },
  "@/hooks/General/useAuth": { AuthProvider: passThrough },
  "@/components/ProviderGlobal/GloablProviders": { __esModule: true, default: passThrough },
  "@/hooks/General/useUndo": { UndoProvider: passThrough },
  "@/lib/contexts/deviceContext": { DeviceProvider: passThrough },
  "@/lib/contexts/ThemeListener": { __esModule: true, default: noop },
  "@/lib/contexts/mobileBlockingContext": { MobileBlockingProvider: passThrough },
  "@/lib/contexts/TourContext": { TourProvider: passThrough },
  "@/hooks/useFlag": { FeatureFlagProvider: passThrough, featureFlagsQueryKey: (userId) => ["feature-flags", userId] },
};

const state = loadModule("src/lib/state.tsx");
const store = loadModule("src/store/index.ts", { "@/lib/state": state });
const boardDisplay = loadModule("src/lib/firstScreen/boardDisplay.ts");
const Provider = loadModule("src/utils/Providers.tsx", {
  ...mocks,
  "@/lib/state": state,
  "@/store": store,
  "@/lib/firstScreen/boardDisplay": boardDisplay,
}).default;

function RailState() {
  const railOn = state.useRecoilValue(store.appShellRailAtom);
  const expanded = state.useRecoilValue(store.appShellRailExpandedAtom);
  return React.createElement("output", { id: "rail-state" }, `${railOn ? "on" : "off"}|${expanded ? "expanded" : "collapsed"}`);
}

function railStateText(markup) {
  return markup.slice(markup.indexOf(">") + 1, markup.lastIndexOf("<"));
}

function boardDocument({ railCollapsed, displayDefaulted }) {
  const now = "2026-10-04T00:30:00.000Z";
  const display = { ...boardDisplay.defaultBoardDisplay(985), railCollapsed };
  return {
    schemaVersion: 1, buildVersion: "test",
    scope: { accountId: 985, route: "/project", generation: "request-9949" },
    authorization: { outcome: "authorized", checkedAt: now },
    fetchedAt: now, now,
    display,
    ...(displayDefaulted ? { displayDefaulted: true } : {}),
    flags: { accountId: 985, evaluatedAt: now, values: {} },
    completeness: "complete", projectsCompleteness: "active-board-only",
    selection: { view: "default", surface: "board", split: null, focus: null },
    data: {
      user: { id: 985, displayName: "QA", email: "qa@example.test", photoURL: "" },
      projectId: 15,
      projects: { accountId: 985, updatedProjects: [{ id: 15, title: "Board" }], notificationsCount: { all: 0, unseen: 0 } },
      payload: { project: { id: 15, title: "Board" }, tasks: [], allViews: [] },
    },
  };
}

function tree(firstScreen) {
  return React.createElement(Provider, {
    initialIsMobile: false, initialIsApple: false, authenticatedUserId: 985, firstScreen, shellSeed: null, flagSeed: null,
  }, React.createElement(RailState));
}

async function hydratedRailState(firstScreen) {
  const container = document.getElementById("root");
  container.innerHTML = renderToString(tree(firstScreen));
  let instance;
  try {
    await React.act(async () => { instance = hydrateRoot(container, tree(firstScreen)); });
    return container.querySelector("#rail-state").textContent;
  } finally {
    if (instance) await React.act(async () => instance.unmount());
    container.innerHTML = "";
  }
}

test("a first visit with no saved display starts the left sidebar exactly where the app shell starts it", () => {
  const appShellDefault = railStateText(renderToString(React.createElement(state.StateRoot, null, React.createElement(RailState))));
  const firstVisit = boardDisplay.defaultBoardDisplay(985);
  const fromDisplay = `${firstVisit.board.railOn ? "on" : "off"}|${firstVisit.railCollapsed ? "collapsed" : "expanded"}`;
  assert.equal(appShellDefault, "on|collapsed", "the app shell default is a visible, collapsed rail");
  assert.equal(fromDisplay, appShellDefault, "the first-visit display default must not contradict the app shell default");
});

test("a saved display keeps whichever rail state the browser stored for that account", () => {
  for (const railCollapsed of [true, false]) {
    const saved = { ...boardDisplay.defaultBoardDisplay(985), railCollapsed };
    assert.equal(boardDisplay.parseBoardDisplay(JSON.stringify(saved), 985, { desktopChat: true }).railCollapsed, railCollapsed);
  }
});

test("a reload with no saved display leaves the left sidebar where the browser saved it", async () => {
  const withoutAnyDisplay = await hydratedRailState(null);
  assert.equal(withoutAnyDisplay, "off|collapsed", "the browser saved a closed rail");
  assert.equal(await hydratedRailState(boardDocument({ railCollapsed: true, displayDefaulted: true })), withoutAnyDisplay,
    "the first-visit default display must not reopen or expand a rail the browser saved closed");
});

test("a saved display still applies its own rail state on every reload", async () => {
  assert.equal(await hydratedRailState(boardDocument({ railCollapsed: false })), "on|expanded");
  assert.equal(await hydratedRailState(boardDocument({ railCollapsed: true })), "on|collapsed");
});

test("switching to an account with no saved display never reopens the rail the browser closed", async () => {
  const closedByUser = await hydratedRailState(null);
  const switchedAccount = await hydratedRailState(boardDocument({ railCollapsed: false, displayDefaulted: true }));
  assert.equal(switchedAccount, closedByUser);
});

test.after(() => dom.window.close());
