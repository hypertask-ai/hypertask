const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const { loader, React } = require("./helpers/htpr-7260-ui.cjs");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const MODAL_FILES = {
  "src/components/PageComponents/Kanban/HeaderComponents/ViewsHeaderKanban.tsx": ["ManageViewsModals", "ViewsForBoardModal"],
  "src/components/PageComponents/Kanban/HeaderComponents/ViewTabsBar.tsx": ["ManageViewsModals", "ViewsForBoardModal"],
  "src/components/PageComponents/Kanban/HeaderComponents/SaveViewHeaderKanban.tsx": ["SaveViewModal"],
  "src/components/PageComponents/Kanban/HeaderComponents/ShellViewControls.tsx": ["OptionPicker", "TableTagGroupPicker"],
  "src/components/PageComponents/Kanban/HeaderComponents/PriorityHeaderKanban.tsx": ["BoardPriorityMode"],
  "src/components/PageComponents/Kanban/KanbanHomepageComponents/Homepage.tsx": ["confirmtTaskDelete", "BoardEmptyState", "ConnectAgentOverlay", "KanbanBulkActionBar"],
};

test("closed board modals load dynamically and skip prefetch", () => {
  for (const [file, modules] of Object.entries(MODAL_FILES)) {
    const source = read(file);
    assert.doesNotMatch(source, /^import (?:ManageViews|ViewsForBoard|SaveViewModal|OptionPickerModal|BoardPriorityMode|TableTagGroupPicker|ConfirmTaskDelete|BoardEmptyState|KanbanBulkActionBar|ConnectAgentOverlay)\b/m, file);
    for (const moduleName of modules) {
      assert.match(source, new RegExp(`\\(\\) => import\\([^)]*${moduleName}`), `${file} loads ${moduleName} dynamically`);
    }
    assert.match(source, /from\s+["']next\/dynamic["']/, `${file} imports dynamic from next/dynamic`);
    assert.match(source, /dynamic\(/, `${file} uses dynamic()`);
    assert.doesNotMatch(source, /void load(?:ManageViews|ViewsForBoard|SaveViewModal|OptionPickerModal|TableTagGroupPicker|BoardPriorityMode)\(\)/, file);
  }
});

function viewsHeaderModals(options) {
  const cn = loader({
    "@/lib/constants/APIRouteConstants": {},
    "@/lib/realtime/client": {},
    "../api/global": {},
  })("src/utils/undoActions/helperFuncs.ts").cn;
  const ViewsHeaderKanban = loader({
    "next/dynamic": { default: () => () => React.createElement("span", { "data-deferred-modal": true }) },
    "@/utils/undoActions/helperFuncs": { cn },
    "@/components/Common/Tooltip": { default: () => null },
    "lucide-react": { Layers: () => null },
    "@/lib/contexts/Kanban/KanbanContainer/KanbanModalContext": {
      useKanbanModalStatesContext: () => ({
        showManageViewsModal: options.showManageViewsModal,
        toggleManageViewsModal: () => {},
        showViewsModal: options.showViewsModal,
        toggleViewsModal: () => {},
      }),
    },
  })("src/components/PageComponents/Kanban/HeaderComponents/ViewsHeaderKanban.tsx").default;
  return renderToStaticMarkup(React.createElement(ViewsHeaderKanban, {
    currentProject: { id: 15, project_view: { user_project_views: [] } },
  }));
}

test("closed board modals stay unmounted until their open state is set", () => {
  const closed = viewsHeaderModals({ showManageViewsModal: false, showViewsModal: false });
  assert.equal(closed.includes("data-deferred-modal"), false);
  const manage = viewsHeaderModals({ showManageViewsModal: true, showViewsModal: false });
  assert.equal((manage.match(/data-deferred-modal/g) || []).length, 1);
  const both = viewsHeaderModals({ showManageViewsModal: true, showViewsModal: true });
  assert.equal((both.match(/data-deferred-modal/g) || []).length, 2);
});
