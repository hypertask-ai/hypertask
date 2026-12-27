const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = () => null;
const tasks = [{ id: 1, title: "First" }, { id: 2, title: "Second" }];
const sections = [{ section_title: "Today", items: tasks }];

function mount(props) {
  const dom = new JSDOM("<div id='root'></div>");
  const previous = { window: global.window, document: global.document, act: global.IS_REACT_ACT_ENVIRONMENT };
  global.window = dom.window;
  global.document = dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const opened = [];
  const TableView = loadModule("src/components/PageComponents/Kanban/TableView/TableView.tsx", {
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: noop },
    "./tableViewShared": { TABLE_GRID_CLASS: "grid", SECTION_CAP: 100, isTaskRow: (row) => row.type === "task" },
    "./useTableState": { useTableState: () => ({
      sections, sortState: [], expanded: new Set(), collapsedSections: new Set(), showCommands: { show: false },
    }) },
    "./useTableColumns": { useTableColumns: () => ({ visibleColumns: [], storedColumnKeys: new Set(), tableMinWidth: 900 }) },
    "./useTableRows": { useTableRows: () => ({ rows: [] }) },
    "./useTableActions": { useTableActions: () => ({ openTask: (task, index) => opened.push([task.id, index]) }) },
    "./useTableKeyboard": { useTableKeyboard: () => ({}) },
    "./TableTaskRow": { createTableRowRenderer: () => ({ renderTaskRow: (task) => React.createElement("li", { key: task.id, className: "table-view-row" }, task.title) }) },
    "../HeaderComponents/ShellViewControls": { ViewControlButton: noop },
    "@/components/Modals/OptionPicker": { default: noop },
    "@/components/Common/TaskRowComponents/TaskListRow": { SplitTitle: ({ tab }) => React.createElement("span", null, tab.project) },
    "./TableCreateTaskControl": { TableCreateTaskControl: noop, getTableCreateTaskControlProps: () => ({}) },
    "@/store": { LOCKED_TABLE_COLUMNS: new Set() },
    "@/utils": { taskBaseUri: "" },
    "@/components/Common/selection-checkbox": { default: noop },
  }).default;
  const { document } = dom.window;
  const root = createRoot(document.getElementById("root"));
  React.act(() => root.render(React.createElement(TableView, {
    _currentProject: null, filteredSections: sections, _sections: sections, ...props,
  })));
  return {
    document,
    opened,
    close() {
      React.act(() => root.unmount());
      global.window = previous.window;
      global.document = previous.document;
      global.IS_REACT_ACT_ENVIRONMENT = previous.act;
      dom.window.close();
    },
  };
}

const isWide = (document) => [...document.querySelectorAll("div")].some((node) => node.style.minWidth === "900px");

test("cards replace the wide table and open the tapped task", () => {
  const view = mount({
    renderCard: (task, onOpen) => React.createElement("button", { "data-card": task.id, onClick: onOpen }, task.title),
  });
  try {
    const cards = [...view.document.querySelectorAll("[data-card]")];
    assert.deepEqual(cards.map((card) => card.textContent), ["First", "Second"]);
    assert.match(view.document.body.textContent, /Today/);
    assert.equal(view.document.querySelector(".table-view-header, .table-view-row"), null);
    assert.equal(isWide(view.document), false);
    React.act(() => cards[1].click());
    assert.deepEqual(view.opened, [[2, 1]]);
  } finally {
    view.close();
  }
});

test("without cards the table keeps its header, rows and width", () => {
  const view = mount({});
  try {
    assert.ok(view.document.querySelector(".table-view-header"));
    assert.equal(view.document.querySelectorAll(".table-view-row").length, 2);
    assert.equal(isWide(view.document), true);
  } finally {
    view.close();
  }
});
