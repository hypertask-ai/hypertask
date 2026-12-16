const assert = require("node:assert/strict");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loader, React } = require("./helpers/htpr-7260-ui.cjs");

const FLAG_MODULE = "@/lib/flags/definitions/htpr-10399-board-views-wrap-toggle";
const FLAG_MOCK = { HTPR_10399_BOARD_VIEWS_WRAP_TOGGLE_FLAG: "htpr-10399-board-views-wrap-toggle" };
const views = [
  { id: "plain", title: "Plain", visibility: "Shared" },
  { id: "smart", title: "Smart", visibility: "Shared" },
];

function viewTabsBarHtml({ flagOn, overflowHidden }) {
  const cn = loader({
    "@/lib/constants/APIRouteConstants": {},
    "@/lib/realtime/client": {},
    "../api/global": {},
  })("src/utils/undoActions/helperFuncs.ts").cn;
  const boardViewsOverflowHiddenAtom = { key: "boardViewsOverflowHidden" };
  const MobileViewContext = React.createContext(false);
  const ViewTabsBar = loader({
    "@/lib/state": { useRecoilValue: (atom) => atom === boardViewsOverflowHiddenAtom ? overflowHidden : [] },
    "@/store": { activeBuiltinViewsAtom: {}, boardViewsOverflowHiddenAtom },
    "@/hooks/useFlag": { useFlag: () => flagOn },
    [FLAG_MODULE]: FLAG_MOCK,
    "next/dynamic": { default: () => () => null },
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
    "@/lib/constants/builtinViews": { getActiveBoardViewId: () => "plain", isBuiltinView: () => false },
    "@prisma/client": { ViewVisibility: { Private: "Private", Shared: "Shared" } },
  })("src/components/PageComponents/Kanban/HeaderComponents/ViewTabsBar.tsx").default;
  return renderToStaticMarkup(React.createElement(ViewTabsBar, {
    project: { id: 15, title: "Product", project_view: { default_view_id: "plain" } },
    forceShow: true,
    appShellRail: true,
  }));
}

function barClasses(options) {
  const dom = new JSDOM(viewTabsBarHtml(options));
  try {
    return dom.window.document.querySelector("#view-tabs-bar").className;
  } finally {
    dom.window.close();
  }
}

function manageViewsHtml(flagOn) {
  const boardViewsOverflowHiddenAtom = { key: "boardViewsOverflowHidden" };
  const values = {
    appShellRailAtom: true,
    currentProjectAtom: { id: 15, ownerId: 6, project_view: { id: "pv", allViews: [], default_view_id: "default", user_project_views: [] } },
    currentUserAtom: { id: 6 },
    hiddenViewTabIdsAtom: {},
    showEmptyViewTabsAtom: false,
    boardViewsOverflowHiddenAtom: false,
    activeBuiltinViewsAtom: {},
  };
  const viewsList = [{ id: "saved", title: "Saved view", visibility: "Shared" }];
  const ManageViews = loader({
    "@/store": {
      appShellRailAtom: "appShellRailAtom",
      currentProjectAtom: "currentProjectAtom",
      currentUserAtom: "currentUserAtom",
      hiddenViewTabIdsAtom: "hiddenViewTabIdsAtom",
      showEmptyViewTabsAtom: "showEmptyViewTabsAtom",
      boardViewsOverflowHiddenAtom,
      activeBuiltinViewsAtom: "activeBuiltinViewsAtom",
    },
    "@/lib/state": {
      useRecoilState: (atom) => React.useState(atom === boardViewsOverflowHiddenAtom ? values.boardViewsOverflowHiddenAtom : values[atom]),
      useRecoilValue: (atom) => values[atom],
      useSetRecoilState: () => () => {},
    },
    "@/hooks/useFlag": { useFlag: () => flagOn },
    [FLAG_MODULE]: FLAG_MOCK,
    "@/hooks/Homepage/Views/useKanbanViews": {
      default: () => ({
        applyBoardLayoutPreference: () => {},
        deleteView: async () => {},
        renameView: async () => {},
        switchViewHandler: () => {},
        updateViewLayout: async () => {},
      }),
    },
    "@/hooks/Homepage/Views/useRenderedViews": {
      default: () => ({ views: viewsList, orderedViews: viewsList, renderedViews: viewsList, viewTaskCounts: new Map() }),
    },
    "@/hooks/Homepage/Views/useViewOrderActions": {
      default: () => ({ resetMyViewOrder: async () => {}, saveMyViewOrder: async () => {}, saveProjectDefault: async () => {} }),
    },
    "@/hooks/MultiPages/useGetAllProjectLabels": {
      useGetAllProjectLabels: () => ({ data: [], isFetched: true, isError: false }),
    },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/lib/smartSplits": { getSmartSplitLabel: () => null },
    "./SmartSplitModal": { default: () => null },
    "@/components/Modals/Common Modals/ConfirmDialog": { default: () => null },
    "@/components/Common/CommonModalComponents": {
      ModalContainerCustom: ({ children }) => React.createElement("div", null, children),
      ModalInput: (props) => React.createElement("input", props),
    },
    "reactstrap": {
      ModalBody: ({ children }) => React.createElement("div", null, children),
      ModalFooter: ({ children }) => React.createElement("div", null, children),
      ModalHeader: ({ children }) => React.createElement("div", null, children),
    },
    "@hello-pangea/dnd": {
      DragDropContext: ({ children }) => children,
      Droppable: ({ children }) => children({ droppableProps: {}, innerRef() {}, placeholder: null }),
      Draggable: ({ children }) => children({ draggableProps: {}, dragHandleProps: {}, innerRef() {} }),
    },
    "@tanstack/react-query": { useQueryClient: () => ({ refetchQueries: async () => {}, invalidateQueries: async () => {} }) },
    "next/navigation": { useRouter: () => ({ refresh() {}, replace() {} }) },
    "@/utils/helperFunctions/Views/ViewOrderHelperFunctions": { asViewOrder: () => undefined, sortViewsByOrder: (views) => views },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getViewFromProject: () => null },
    "@/utils/helperFunctions/Views/ProjectViewState": { replaceProjectViewForCurrentBoard: (value) => value },
    "@/lib/constants/builtinViews": {
      BUILTIN_VIEWS: [], BUILTIN_VIEW_IDS: [], isBuiltinView: () => false,
      getViewToActivateWhenHidden: () => undefined, viewTabPreferenceKey: (id, viewId) => `${id}:${viewId}`,
    },
    "@/models/Views/model": {},
    "react-hot-toast": { default: Object.assign(() => {}, { success() {} }) },
    "@/lib/errors/userError": { notifyError: () => {} },
    axios: { default: { isAxiosError: () => false } },
  })("src/components/Modals/ViewModals/ManageViewsModals.tsx").default;
  return renderToStaticMarkup(React.createElement(ManageViews, { toggle() {} }));
}

test("flag on and overflow hidden off wraps the desktop view tabs onto multiple lines", () => {
  const classes = barClasses({ flagOn: true, overflowHidden: false });
  assert.match(classes, /(?:^|\s)flex-wrap(?:\s|$)/);
  assert.doesNotMatch(classes, /flex-nowrap/);
});

test("flag on with overflow hidden on keeps the single scrolling row", () => {
  const classes = barClasses({ flagOn: true, overflowHidden: true });
  assert.match(classes, /(?:^|\s)flex-nowrap(?:\s|$)/);
  assert.match(classes, /(?:^|\s)overflow-x-auto(?:\s|$)/);
  assert.doesNotMatch(classes, /flex-wrap/);
});

test("flag off keeps the single scrolling row", () => {
  const classes = barClasses({ flagOn: false, overflowHidden: false });
  assert.match(classes, /(?:^|\s)flex-nowrap(?:\s|$)/);
  assert.match(classes, /(?:^|\s)overflow-x-auto(?:\s|$)/);
  assert.doesNotMatch(classes, /flex-wrap/);
});

test("Manage views shows the Overflow hidden toggle only when the flag is on", () => {
  const on = new JSDOM(manageViewsHtml(true)).window.document;
  const toggle = on.querySelector('button[role="switch"][aria-label="Overflow hidden"]');
  assert.ok(toggle, "flag on renders the Overflow hidden switch");
  assert.equal(toggle.getAttribute("aria-checked"), "false");
  const off = new JSDOM(manageViewsHtml(false)).window.document;
  assert.equal(off.querySelector('button[aria-label="Overflow hidden"]'), null);
  assert.ok(off.querySelector('[role="switch"]'), "Show views with 0 tasks row still renders");
});
