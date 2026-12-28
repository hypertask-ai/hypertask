const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { QueryClient } = require("@tanstack/react-query");
const { loadModule } = require("./helpers/loadModule.cjs");

const FIRST_BOARD = 7049;
const SECOND_BOARD = 15;
const DONE_VIEW = "/project?id=15&view=done";
const noop = () => {};
const user = { id: 985 };
const project = (id) => ({ id, title: `Board ${id}`, project_view: { allViews: [{ slug: "done" }], user_project_views: [] } });
const data = { updatedProjects: [project(FIRST_BOARD), project(SECOND_BOARD)] };
const ticket = (uniqueIndex) => ({
  id: 1000 + uniqueIndex, projectId: SECOND_BOARD, uniqueIndex, status: "Normal", title: "Card title",
  description_: { content: "<p>Card body</p>" }, totalComments: 0,
});
const viewHelpers = { getViewFromProject: () => ({ type: "Default" }), getActiveSortingModeFromProject: () => "manual", pinProjectToUrlView: (value) => value };
const homepage = { isBoardPayloadHydrated: () => true };
const normalizeRequestedProjectId = (value) => Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

function loadBoard(router, navigation, cookies) {
  const shared = {
    "next/navigation": navigation,
    "@tanstack/react-query": { useQueryClient: () => router.client },
    "@/lib/state": { useRecoilValue: () => false, useRecoilState: () => ["board", noop], useSetRecoilState: () => noop },
    "@/store": {},
    "@/utils/api/Homepage": homepage,
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": viewHelpers,
    "@/hooks/Homepage/useGetBoards": { PROJECTS_ALL_QUERY_KEY: ["projectsAll"], normalizeRequestedProjectId },
  };
  const landing = loadModule("src/app/[...boardURL]/LandingPage.tsx", {
    ...shared,
    "../unauthorized/page": { default: noop },
    "./LandingPageSection": {},
    "./LandingPageShared": { useCommittedBoardReadinessTrace: () => null },
    "./landingBoardLifecycle": { useLandingSurfaceReconciliation: noop, useMissingBoardRetry: noop },
    "./useLandingBoardSurface": {},
    "./NoBoardsEmptyState": { default: noop },
    "./BlockedViewRule": { default: noop },
    "@/lib/analytics/boardReadinessPhases": { createBoardReadinessRouteEntryId: () => 1 },
    "@/lib/analytics/boardSwitchLatency": { boardSwitchIntentHoldsAddressRepair: () => false },
    "@/components/Global/FirstScreenMobileChrome": { default: noop },
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
    "@/lib/firstScreen/BoardDocumentBoundary": { default: noop },
    "@/lib/firstScreen/boardDocument": { getBoardDocument: () => null },
    "@/models/enums": {},
    "@/hooks/Inbox/useGetNotifications": {},
    "@/components/PageComponents/Kanban/KanbanHomepageComponents/Homepage": { default: noop },
    "@/lib/contexts/Kanban/KanbanContainer/KanbanModalContext": {},
    "@/hooks/MultiPages/useGetAllAccessibleBoardList": {},
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/lib/demo/guest": { isGuestUser: () => false },
    "@/lib/aiChat/guestAutoOpen": {},
    "@/lib/constants/builtinViews": {},
    "@/components/PageComponents/Kanban/HeaderComponents/CycleBoardMeta": { default: noop },
    "@/hooks/Homepage/useSyncedBoardReadModel": { usePreparedBoardReadModel: () => ({ authorizeAndPublishLocalBoard: noop, cancelPreparedLocalPublication: noop }) },
    "@/lib/boardSync/pilot": { getBoardSyncPilotEnabled: () => false },
    "@/lib/boardStartup/landingBoardEffects": { useBoardPayloadHydration: noop },
    "@/lib/contexts/boardStartupContext": { useBoardStartup: () => ({ releaseSecondaryStartup: noop, secondaryStartupEnabled: false }) },
    "@/lib/boardStartup/secondaryRequests": {},
    "@/lib/localReadModels/clear": {},
  });
  const effects = loadModule("src/lib/boardStartup/landingBoardEffects.ts", {
    ...shared,
    "@/hooks/General/useHydrated": { useHydrated: () => true },
    "@/lib/boardBootstrap/earlyBoardBootstrap": {},
    "@/lib/clientCookies": { setClientCookie: (name, value) => { cookies[name] = value; } },
    "@/utils/api/helperFunctions": { addLastActivityAt: noop },
  });
  return function Board({ slugs, drawn }) {
    const access = landing.useLandingBoardAccess({ slugsProp: slugs, user });
    const projectIndex = data.updatedProjects.findIndex(({ id }) => String(id) === access.slugs);
    const welcomeAiHandledRef = React.useRef(false);
    drawn.push(`${access.slugs}:${access.currentView ?? "default"}`);
    landing.useLandingBoardHydration({
      ...access, user, data, projectIndex, welcomeAiHandledRef, surfaceInitializedFor: access.surfaceInitializationKey,
      pathname: router.pathname, hydrationFailedProjectId: null, dataFetching: false,
      setAiChatExplicitOpenAt: noop, setShowAiChatInterface: noop,
    });
    effects.useLandingStartupEffects({
      user, data, projectIndex, slugs: access.slugs, currentView: access.currentView, setShowAiChatInterface: noop,
      isGuest: false, isMblForChat: false, secondaryStartupEnabled: false,
    });
    return React.createElement("main", { id: "kanban-page-container" }, `Board ${access.slugs}`);
  };
}

async function openApp(t, firstUrl) {
  const dom = new JSDOM('<div id="root"></div>', { url: `https://app.hypertask.ai${firstUrl}` });
  const names = ["window", "document", "Event", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  Object.assign(global, { window: dom.window, document: dom.window.document, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  dom.window.HTMLElement.prototype.getClientRects = function () { return this.closest("[hidden]") ? [] : [{}]; };
  window.scrollTo = noop;
  window.addEventListener("popstate", (event) => window.dispatchEvent(new window.CustomEvent("cached-task-detail-popstate", { detail: event })), true);

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = { client, pathname: "", search: new URLSearchParams(), calls: [] };
  const routerApi = { replace: (url) => router.calls.push(url), refresh: noop };
  const navigation = { usePathname: () => router.pathname, useSearchParams: () => router.search, useRouter: () => routerApi };
  const cookies = {};
  const drawn = [];
  const Board = loadBoard(router, navigation, cookies);
  const cache = loadModule("src/lib/navigation/cachedTaskDetail.ts", { "@/lib/boardSync/revocationTombstone": { isBoardRevocationTombstoned: () => false } });
  const Ticket = ({ projectId, uniqueIndex }) => React.createElement("article", { "data-task-detail-path": `/detail/project-${projectId}/${uniqueIndex}` },
    React.createElement("textarea", { id: "title-input", defaultValue: "Card title" }));
  const Navigation = loadModule("src/components/PageComponents/TaskDetail/CachedTaskDetailNavigation.tsx", {
    "@/lib/state": { useRecoilValue: () => user },
    "@/store": { currentUserAtom: "user" },
    "next/navigation": navigation,
    "@tanstack/react-query": { useQueryClient: () => client },
    "@/lib/navigation/cachedTaskDetail": cache,
    "@/lib/analytics/productPerformance": { PRODUCT_PERFORMANCE_READY_EVENT: "ready" },
    "@/hooks/Task Detail/useTicketShell": { loadTicketShell: async () => {}, useTicketHydrated: () => true, useTicketShell: () => undefined },
    "@/components/Modals/SwipeUnread/EmbeddedTaskDetail": { __esModule: true, default: Ticket },
  }).default;
  const root = createRoot(document.getElementById("root"));
  t.after(async () => {
    await React.act(async () => root.unmount());
    client.clear();
    dom.window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  });
  const settle = async (run) => {
    await React.act(async () => { await run(); });
    for (let turn = 0; turn < 6; turn += 1) await React.act(() => new Promise((resolve) => setTimeout(resolve, 2)));
  };
  const firstBoard = new URL(window.location.href).searchParams.get("id");
  const routerCatchesUp = () => settle(() => {
    router.pathname = window.location.pathname;
    router.search = new URLSearchParams(window.location.search);
    root.render(React.createElement(Navigation, { accountId: user.id }, React.createElement(Board, { slugs: firstBoard, drawn })));
  });
  await routerCatchesUp();
  return {
    router, cookies, drawn, routerCatchesUp,
    address: () => window.location.pathname + window.location.search,
    switchTo: async (url) => {
      await settle(() => window.history.pushState({}, "", url));
      await routerCatchesUp();
    },
    openTicket: async (uniqueIndex) => {
      await settle(() => assert.ok(cache.openCachedTaskDetail({
        queryClient: client, accountId: user.id, projectId: SECOND_BOARD, uniqueIndex,
        href: `/detail/project-${SECOND_BOARD}/${uniqueIndex}`, task: ticket(uniqueIndex),
      })));
      await routerCatchesUp();
    },
    goBackTo: (url) => settle(() => {
      window.history.replaceState({}, "", url);
      window.dispatchEvent(new window.PopStateEvent("popstate", { state: {} }));
    }),
    ticketShown: () => !!document.querySelector("#title-input"),
    boardShown: () => {
      const board = document.querySelector("#kanban-page-container");
      return board && !board.closest("[hidden]") ? board.textContent : null;
    },
  };
}

for (const [name, firstUrl, tickets] of [
  ["a ticket opened after switching boards", "/project?id=7049&view=default", [31]],
  ["a ticket opened after switching view tabs", "/project?id=15&view=default", [31]],
  ["the second ticket opened after switching boards", "/project?id=7049&view=default", [31, 32]],
]) {
  test(`going back from ${name} returns to the same board and view`, async (t) => {
    const app = await openApp(t, firstUrl);
    await app.switchTo(DONE_VIEW);
    assert.equal(app.cookies.previousBoard, "project-15|&|done");
    for (const uniqueIndex of tickets) await app.openTicket(uniqueIndex);
    assert.ok(app.ticketShown());
    assert.equal(app.router.search.toString(), "", "the router forgets the board while the ticket is open");
    app.drawn.length = 0;
    app.router.calls.length = 0;

    await app.goBackTo(DONE_VIEW);
    assert.ok(app.drawn.length > 0);
    assert.deepEqual([...new Set(app.drawn)], ["15:done"], "no draw may show another board or view");
    assert.equal(app.address(), DONE_VIEW);
    assert.deepEqual([...new Set(app.router.calls)], [DONE_VIEW]);
    assert.equal(app.cookies.previousBoard, "project-15|&|done");
    assert.equal(app.ticketShown(), false);
    assert.equal(app.boardShown(), "Board 15", "the page must not stay white");

    await app.routerCatchesUp();
    assert.deepEqual([...new Set(app.drawn)], ["15:done"]);
    assert.equal(app.address(), DONE_VIEW);
    assert.equal(app.cookies.previousBoard, "project-15|&|done");
  });
}

const addressRules = () => loadModule("src/lib/navigation/useBoardSearchParams.ts", { "next/navigation": {} });

test("the address answers only while the router still names a ticket", () => {
  const { boardSearchDuringTicketRoute } = addressRules();
  assert.equal(boardSearchDuringTicketRoute("/detail/project-15/31", "?id=15&view=done", "id=7049"), "?id=15&view=done");
  assert.equal(boardSearchDuringTicketRoute("/detail/project-15/31", null, "id=15&view=done"), "id=15&view=done");
  assert.equal(boardSearchDuringTicketRoute("/project", "?id=7049", "id=7049"), null, "a router push is ahead of the address");
  assert.equal(boardSearchDuringTicketRoute(null, "?id=7049", null), null);
});

test("address repair leaves an address that names another board alone", () => {
  const { addressNamesAnotherBoard } = addressRules();
  const address = (pathname, search) => ({ pathname, search });
  assert.equal(addressNamesAnotherBoard(address("/project", "?id=15&view=done"), "7049"), true);
  assert.equal(addressNamesAnotherBoard(address("/project", "?id=15&view=done"), "15"), false);
  for (const search of ["", "?id=", "?id=undefined", "?id=null"]) {
    assert.equal(addressNamesAnotherBoard(address("/project", search), "7049"), false, `${search} still needs repair`);
  }
  assert.equal(addressNamesAnotherBoard(address("/detail/project-15/31", ""), "7049"), false);
});
