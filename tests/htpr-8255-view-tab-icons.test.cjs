const assert = require("node:assert/strict");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loader, React } = require("./helpers/htpr-7260-ui.cjs");

const cn = loader({
  "@/lib/constants/APIRouteConstants": {},
  "@/lib/realtime/client": {},
  "../api/global": {},
})("src/utils/undoActions/helperFuncs.ts").cn;
const MobileViewContext = React.createContext(false);

const views = [
  { id: "plain", title: "Plain", visibility: "Shared" },
  { id: "smart", title: "Smart", visibility: "Shared" },
];

function render(appShellRail) {
  const ViewTabsBar = loader({
    "@/lib/state": { useRecoilValue: () => [] },
    "@/store": { activeBuiltinViewsAtom: {}, boardViewsOverflowHiddenAtom: {} },
    "@/hooks/useFlag": { useFlag: () => false },
    "next/dynamic": { default: () => () => null },
    "@/lib/flags/definitions/htpr-10399-board-views-wrap-toggle": { HTPR_10399_BOARD_VIEWS_WRAP_TOGGLE_FLAG: "htpr-10399-board-views-wrap-toggle" },
    "@/hooks/Homepage/Views/useKanbanViews": { default: () => ({ switchViewHandler: () => {} }) },
    "@/hooks/Homepage/Views/useRenderedViews": {
      default: () => ({ renderedViews: views, orderedViews: views, viewTaskCounts: new Map() }),
    },
    "@/hooks/Homepage/Views/useViewOrderActions": { default: () => ({ saveMyViewOrder: () => {} }) },
    "@/lib/contexts/mobileContext": { MobileViewContext },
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
    "@/lib/constants/builtinViews": {
      getActiveBoardViewId: () => "plain",
      isBuiltinView: () => false,
    },
    "@prisma/client": { ViewVisibility: { Private: "Private", Shared: "Shared" } },
  })("src/components/PageComponents/Kanban/HeaderComponents/ViewTabsBar.tsx").default;
  const html = renderToStaticMarkup(React.createElement(ViewTabsBar, {
    project: { id: 15, project_view: { default_view_id: "plain" } }, forceShow: true, appShellRail,
  }));
  const dom = new JSDOM(html);
  try {
    return [...dom.window.document.querySelectorAll('[aria-label="Smart split"]')]
      .map(icon => icon.getAttribute("class") || "");
  } finally {
    dom.window.close();
  }
}

for (const appShellRail of [true, false]) {
  const where = appShellRail ? "rail tabs" : "classic tabs";
  test(`${where}: no smart split sparkle`, () => {
    assert.deepEqual(render(appShellRail), []);
  });
}
