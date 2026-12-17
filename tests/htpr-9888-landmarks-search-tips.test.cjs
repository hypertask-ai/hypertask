const test = require("node:test");
const assert = require("node:assert/strict");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

function staticDocument(element) {
  return new JSDOM(renderToStaticMarkup(element));
}

function assertSingleLandmark(scope, title) {
  const mains = scope.querySelectorAll("main");
  assert.equal(mains.length, 1, "exactly one main landmark");
  assert.equal(scope.querySelector("main main"), null, "no nested main landmark");
  const headings = scope.querySelectorAll("h1");
  assert.equal(headings.length, 1, "exactly one h1");
  const heading = mains[0].querySelector("h1");
  assert.equal(heading, headings[0], "the h1 sits inside the main landmark");
  assert.equal(heading.textContent.trim(), title);
  assert.match(heading.className, /sr-only/);
  assert.equal(mains[0].firstElementChild, heading, "the h1 is the first element of the landmark");
  return mains[0];
}

test("the inbox screen renders one main landmark with its heading around the inbox", async () => {
  const Inbox = loader({
    "next/headers": {
      cookies: async () => ({ get: (name) => (name === "nookies_user" ? { value: JSON.stringify({ id: 985 }) } : undefined) }),
    },
    "next/navigation": { redirect: () => { throw new Error("the signed-in inbox must not redirect"); } },
    "./Inbox": { default: () => React.createElement("div", { "data-inbox-body": "" }) },
    "@/lib/firstScreen/BoardDocumentBoundary": { default: ({ children }) => children },
    "@/lib/firstScreen/serverInboxDocument": { getServerInboxDocument: async () => ({ data: { user: { id: 985 }, isInboxZero: false } }) },
    "@/lib/contexts/InboxZeroContext": { InboxZeroProvider: ({ children }) => children },
    "@/utils/controllers/projects/getById": { default: async () => null },
  })("src/app/inbox/page.tsx");
  const page = await Inbox.default({ searchParams: Promise.resolve({}) });
  const dom = staticDocument(page);
  const main = assertSingleLandmark(dom.window.document.body, "Inbox");
  assert.ok(main.querySelector("[data-inbox-body]"), "the inbox body sits inside the landmark");
  dom.window.close();
});

test("the search screen keeps one landmark, its heading and steady-width split counts", async () => {
  const task = (taskId) => ({
    taskId,
    projectId: 15,
    projectTitle: "Roadmap",
    uniqueIndex: taskId,
    ticketNumber: `HTPR-${taskId}`,
    taskTitle: `Result ${taskId}`,
    searchGroup: "other",
    highlight: {},
  });
  const results = { All: [task(1), task(2), task(3)], Roadmap: [task(1), task(2), task(3)], Other: [task(4)] };
  const tabs = Object.keys(results);
  const SearchComp = loader({
    "@/hooks/Search/useSearch": {
      useSearch: () => ({
        availableSearchBoards: [],
        setSelectedIndex() {},
        selectedIndex: null,
        tasksInputRef: { current: null },
        inputValue: "result",
        responseMessage: "None",
        typedTasks: results.All,
        isSearchDraft: false,
        ulRef: { current: null },
        handleLinkClick: async () => {},
        handleMouseEnter() {},
        handleMouseLeave() {},
        handleMouseMove() {},
        searchCache: { history: [] },
        updateSearchHistory() {},
        showCommands: { show: false },
        setInputValue() {},
        liSelectedRef: { current: null },
        tabs,
        activeSplit: 0,
        updateSplitAndTasks() {},
        results,
        includeArchived: false,
        setIncludeArchivedResults() {},
      }),
    },
    "@/hooks/useFlag": { useFlag: () => false, useFlagLoaded: () => false, useFlagReady: () => true },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "next/navigation": { useRouter: () => ({ push() {}, replace() {} }), useSearchParams: () => new URLSearchParams("") },
    "@/lib/aiChatDisplayMode": { buildFullScreenChatPath: () => "/chat" },
    "@/lib/search/autocomplete": { highlightedSearchSnippet: () => [], highlightedTitle: () => null },
    "@/components/Labels/LabelWrapper": { default: ({ children }) => children },
    "@/lib/state": { useRecoilValue: () => false, useSetRecoilState: () => () => {}, useRecoilState: () => [null, () => {}] },
    "@/store": { aiChatPendingPromptAtom: {}, appShellRailAtom: {}, showCommandsAtom: {} },
    "@/components/ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({ openAIChatInterface() {} }) },
    "@/components/PageComponents/Kanban/HeaderComponents/AppShellRail": { default: () => null },
    "@/styles/search.module.scss": { default: { links_modal: "links_modal", list_container: "list_container", list_container_pane: "list_container_pane", links_list: "links_list" } },
    "./search-autocomplete.css": {},
    "./SearchChipsInput": { default: () => null },
    "@/lib/configs/search.config": { searchConfig: { elementIds: { results: { id: "search-results", childKeys: "search-result" } } } },
  })("src/app/search/SearchComp.tsx").default;
  const screen = mount();
  try {
    await screen.render(React.createElement(SearchComp, { _searchTerm: "result", _includeArchived: false, currentUser: { id: 985 } }));
    const main = assertSingleLandmark(screen.container, "Search");
    assert.ok(main.querySelector("#search-results"), "the result list sits inside the landmark");
    const counts = [...main.querySelectorAll(".footer_tags")].filter((node) => /^\d+$/.test(node.textContent.trim()));
    assert.equal(counts.length, tabs.length);
    for (const count of counts) assert.match(count.className, /tabular-nums/);
  } finally {
    screen.close();
  }
});

test("the board view tab count keeps digit-width steady", () => {
  const cn = loader({
    "@/lib/constants/APIRouteConstants": {},
    "@/lib/realtime/client": {},
    "../api/global": {},
  })("src/utils/undoActions/helperFuncs.ts").cn;
  const views = [{ id: "plain", title: "Plain", visibility: "Shared" }];
  const ViewTabsBar = loader({
    "@/lib/state": { useRecoilValue: () => [] },
    "@/store": { activeBuiltinViewsAtom: {}, boardViewsOverflowHiddenAtom: {} },
    "@/lib/flags/definitions/htpr-10399-board-views-wrap-toggle": { HTPR_10399_BOARD_VIEWS_WRAP_TOGGLE_FLAG: "htpr-10399-board-views-wrap-toggle" },
    "@/hooks/Homepage/Views/useKanbanViews": { default: () => ({ switchViewHandler: () => {} }) },
    "@/hooks/Homepage/Views/useRenderedViews": {
      default: () => ({ renderedViews: views, orderedViews: views, viewTaskCounts: new Map([["plain", 128]]) }),
    },
    "@/hooks/Homepage/Views/useViewOrderActions": { default: () => ({ saveMyViewOrder: () => {} }) },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/utils/undoActions/helperFuncs": { cn },
    "@/components/Common/Tooltip": { default: () => null },
    "@/components/Modals/ViewModals/ManageViewsModals": { default: () => null },
    "@/components/Modals/ViewModals/ViewsForBoardModal": { default: () => null },
    "@/lib/contexts/Kanban/KanbanContainer/KanbanModalContext": {
      useKanbanModalStatesContext: () => ({
        showManageViewsModal: false, toggleManageViewsModal: () => {},
        showViewsModal: false, toggleViewsModal: () => {},
      }),
    },
    "@/lib/constants/builtinViews": { getActiveBoardViewId: () => "plain", isBuiltinView: () => false },
    "@/hooks/useFlag": { useFlag: () => false },
    "next/dynamic": { default: () => () => null },
    "@prisma/client": { ViewVisibility: { Private: "Private", Shared: "Shared" } },
  })("src/components/PageComponents/Kanban/HeaderComponents/ViewTabsBar.tsx").default;
  const dom = staticDocument(React.createElement(ViewTabsBar, {
    project: { id: 15, title: "Product", project_view: { default_view_id: "plain" } },
    appShellRail: true,
    forceShow: true,
  }));
  const count = [...dom.window.document.querySelectorAll("p")].find((node) => node.textContent.trim() === "128");
  assert.ok(count, "the view tab renders its count");
  assert.match(count.className, /tabular-nums/);
  dom.window.close();
});

test("search tips name only generic people and boards", () => {
  const { SEARCH_TIPS } = loader()("src/lib/search/autocomplete.ts");
  const tips = Object.values(SEARCH_TIPS);
  assert.ok(tips.length >= 10);
  for (const tip of tips) {
    for (const internal of ["Hicham", "Kamil", "Product Board"]) {
      assert.equal(tip.example.includes(internal), false, `tip ${tip.example} leaks ${internal}`);
    }
  }
  assert.equal(SEARCH_TIPS.commenter.example, "commenter:@alex");
  assert.equal(SEARCH_TIPS.from.example, "from:@sam");
  assert.equal(SEARCH_TIPS.assignee.example, "assignee:@sam");
  assert.equal(SEARCH_TIPS.in.example, 'in:"Roadmap"');
  assert.equal(SEARCH_TIPS.board.example, 'board:"Roadmap"');
});

test("the ticket footer reads change status (move) and no tip glues a word to its bracket", () => {
  const tips = loader()("src/components/Global/ConstantsQuickTips.ts");
  assert.equal(tips.TaskDetailTipsConstants.find((tip) => tip.key[0] === "M").hint, "change status (move)");
  const hints = Object.values(tips).flatMap((list) => list.map((tip) => tip.hint));
  assert.deepEqual(hints.filter((hint) => /[a-z]\(/.test(hint)), []);
});
