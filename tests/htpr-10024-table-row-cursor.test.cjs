const assert = require("node:assert/strict");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = () => null;

const { createTableRowRenderer } = loadModule(
  "src/components/PageComponents/Kanban/TableView/TableTaskRow.tsx",
  {
    "@/lib/firstScreen/display": { projectDisplayDate: () => "" },
    "@/components/Modals/TaskPriority/PriorityLabelComponent": { default: noop },
    "@/components/Modals/TaskEstimate/EstimateLabelComponent": { default: noop },
    "@/components/Modals/CreateLabel/TaskLabelComponent": { default: noop },
    "@/components/Labels/DueDateLabel": { default: noop },
    "@/utils/generateTime": { default: () => "", formatDateWithYearIfPast: () => "" },
    "@/lib/staleness": { stalenessLevel: () => "fresh" },
    "lucide-react": { TriangleAlert: noop, Zap: noop },
    "@/components/PageComponents/Kanban/KanbanTaskComponents/BlockerChip": { BlockerTaskChip: noop },
    "@/lib/boardTimeTotals": { displayedBoardTimeSeconds: () => 0 },
    "@/lib/timeDuration": { formatElapsed: () => "" },
    "@/components/Common/selection-checkbox": { default: noop },
    "./tableViewShared": {
      TABLE_GRID_CLASS: "grid",
      LABEL_CLASS: "label",
      taskInColumnDays: () => 0,
      taskNoCommentDays: () => 0,
      taskOnBoardDays: () => 0,
      isCustomFieldSortColumn: () => false,
      getCustomFieldValue: () => null,
      customFieldIdFromSortColumn: () => 0,
      renderAssigneeAvatars: () => null,
    },
  },
);

function renderRow({ tagGroupingActive, rowSectionId }) {
  const { renderTaskRow } = createTableRowRenderer({
    snapshot: null,
    tagGroupingActive,
    selectedIndex: -1,
    dragOverSectionId: null,
    currentProjectSectionIds: new Set([10]),
    sortState: [],
    openTask: () => {},
    customFieldBySortColumn: new Map(),
    frozenColumnOffset: () => 0,
    getTicketText: () => "HTPR-10024",
    _currentProject: { id: 15 },
    sectionTitleBySid: new Map([[10, "Backlog"]]),
    timeTotals: new Map(),
    timeNow: Date.now(),
    draggedTaskRef: { current: null },
    clearTaskDrag: () => {},
    handleMouseEnter: () => {},
    handleMouseLeave: () => {},
    gridTemplateColumns: "1fr",
    enableMyTasksBulkSelection: false,
    myTasksBulk: null,
    visibleColumns: [{ key: "title" }],
  });

  const element = renderTaskRow(
    { id: 42, title: "Clickable table row", sectionId: 10, section: "Backlog" },
    0,
    "42",
    rowSectionId,
  );
  const dom = new JSDOM(`<ul>${renderToStaticMarkup(element)}</ul>`);
  return dom.window.document.querySelector("li.table-view-row");
}

test("tag-grouped table rows keep a pointer cursor while drag-and-drop stays disabled", () => {
  const row = renderRow({ tagGroupingActive: true, rowSectionId: "tag:7" });
  assert.ok(row, "expected table row to render");
  const classes = row.getAttribute("class").split(/\s+/);
  assert.equal(row.getAttribute("draggable"), "false");
  assert.ok(classes.includes("cursor-pointer"), classes.join(" "));
  assert.ok(!classes.includes("cursor-not-allowed"), classes.join(" "));
});

test("column-grouped table rows remain draggable with a pointer cursor", () => {
  const row = renderRow({ tagGroupingActive: false, rowSectionId: 10 });
  assert.ok(row, "expected table row to render");
  const classes = row.getAttribute("class").split(/\s+/);
  assert.equal(row.getAttribute("draggable"), "true");
  assert.ok(classes.includes("cursor-pointer"), classes.join(" "));
  assert.ok(!classes.includes("cursor-not-allowed"), classes.join(" "));
});
