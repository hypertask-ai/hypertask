const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const { definitions } = require("./helpers/flag-files.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const { loader, React } = require("./helpers/htpr-7260-ui.cjs");

const KEY = "htpr-9936-defer-startup-banners-modals";
const SYMBOL = "HTPR_9936_DEFER_STARTUP_BANNERS_MODALS_FLAG";
const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("the startup deferral flag registers for Owner and QA and accepts stub values", async () => {
  const definition = definitions().find(({ key }) => key === KEY);
  assert.ok(definition);
  assert.equal(definition.defaultMode, "OWNER_AND_QA");
  assert.equal(definition.kind, "improvement");
  assert.equal(definition.shippedOn, "2026-12-16");
  assert.equal(definition.releaseRisk.risk, "small");
  assert.equal(await stubFlags({ [KEY]: true }).isFeatureEnabled(KEY), true);
  assert.equal(await stubFlags({ [KEY]: false }).isFeatureEnabled(KEY), false);
});

const MODAL_FILES = {
  "src/components/PageComponents/Kanban/HeaderComponents/ViewsHeaderKanban.tsx": ["ManageViewsModals", "ViewsForBoardModal"],
  "src/components/PageComponents/Kanban/HeaderComponents/ViewTabsBar.tsx": ["ManageViewsModals", "ViewsForBoardModal"],
  "src/components/PageComponents/Kanban/HeaderComponents/SaveViewHeaderKanban.tsx": ["SaveViewModal"],
  "src/components/PageComponents/Kanban/HeaderComponents/ShellViewControls.tsx": ["OptionPicker", "TableTagGroupPicker"],
  "src/components/PageComponents/Kanban/HeaderComponents/PriorityHeaderKanban.tsx": ["BoardPriorityMode"],
  "src/components/PageComponents/Kanban/KanbanHomepageComponents/Homepage.tsx": ["confirmtTaskDelete", "BoardEmptyState", "ConnectAgentOverlay", "KanbanBulkActionBar"],
};

test("closed board modals load dynamically and skip prefetch behind the flag", () => {
  for (const [file, modules] of Object.entries(MODAL_FILES)) {
    const source = read(file);
    assert.doesNotMatch(source, /^import (?:ManageViews|ViewsForBoard|SaveViewModal|OptionPickerModal|BoardPriorityMode|TableTagGroupPicker|ConfirmTaskDelete|BoardEmptyState|KanbanBulkActionBar|ConnectAgentOverlay)\b/m, file);
    for (const moduleName of modules) {
      assert.match(source, new RegExp(`\\(\\) => import\\([^)]*${moduleName}`), `${file} loads ${moduleName} dynamically`);
    }
    assert.match(source, /from\s+["']next\/dynamic["']/, `${file} imports dynamic from next/dynamic`);
    assert.match(source, /dynamic\(/, `${file} uses dynamic()`);
    assert.match(source, new RegExp(`useFlag\\(${SYMBOL}\\)`), file);
  }
  const provider = read("src/components/ProviderGlobal/GloablProviders.tsx");
  assert.match(provider, new RegExp(`useFlag\\(${SYMBOL}\\)`));
  assert.match(provider, /!mbl && !deferStartupBannersModals && <NotificationPromoteBanner \/>/);
});

function viewsHeaderModals(options) {
  const cn = loader({
    "@/lib/constants/APIRouteConstants": {},
    "@/lib/realtime/client": {},
    "../api/global": {},
  })("src/utils/undoActions/helperFuncs.ts").cn;
  const ViewsHeaderKanban = loader({
    "@/hooks/useFlag": { useFlag: () => options.flagOn },
    "@/lib/flags/definitions/htpr-9936-defer-startup-banners-modals": { [SYMBOL]: KEY },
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
  const closed = viewsHeaderModals({ flagOn: true, showManageViewsModal: false, showViewsModal: false });
  assert.equal(closed.includes("data-deferred-modal"), false);
  const manage = viewsHeaderModals({ flagOn: true, showManageViewsModal: true, showViewsModal: false });
  assert.equal((manage.match(/data-deferred-modal/g) || []).length, 1);
  const both = viewsHeaderModals({ flagOn: false, showManageViewsModal: true, showViewsModal: true });
  assert.equal((both.match(/data-deferred-modal/g) || []).length, 2);
});
