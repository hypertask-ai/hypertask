const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const { useTableRows } = loadModule("src/components/PageComponents/Kanban/TableView/useTableRows.ts", {
  "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
  "@/lib/myTasksBulkSelection": { visibleTasksFromRows: () => [] },
  "@/lib/table-view/tableGroupByTag": { tableTaskRowKey: (id, sid) => `${id}:${sid}` },
  "./tableSortFlatten": {},
  "./tableCreateTask": { tableSectionKey: (section) => section.id },
  "./tableViewShared": { SECTION_CAP: 20, isTaskRow: (row) => row.type === "task", getSortComparator: () => assert.fail("nothing is sorted here") },
});

const context = {
  sortState: [], sections: [{ id: 4, items: [{ id: 1 }, { id: 2 }] }], expanded: new Set(), collapsedSections: new Set(),
  _currentProject: null, setSelectedIndex: () => {}, updateActiveItemAndItemInView: () => {},
};

for (const [name, index, startLeft] of [["opening My Tasks", 0, 0], ["moving down a table that is scrolled right", 1, 120]]) {
  test(`${name} brings the row into view without sliding the table sideways`, async (t) => {
    const dom = new JSDOM('<div class="table-hscroll"><li id="inbox-1:4" tabindex="0"></li><li id="inbox-2:4" tabindex="0"></li></div><div id="root"></div>');
    const names = ["window", "document", "HTMLElement", "IS_REACT_ACT_ENVIRONMENT"];
    const previous = names.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]);
    Object.assign(global, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
    const table = document.querySelector(".table-hscroll");
    table.scrollLeft = startLeft;
    dom.window.Element.prototype.scrollIntoView = () => { table.scrollTop = 50; table.scrollLeft = 24; };
    let rows;
    const Table = () => { rows = useTableRows(context); return null; };
    const renderer = createRoot(document.getElementById("root"));
    t.after(async () => {
      await React.act(async () => renderer.unmount());
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(global, key, descriptor);
        else delete global[key];
      }
      dom.window.close();
    });
    await React.act(async () => renderer.render(React.createElement(Table)));
    await React.act(async () => rows.focusTo(index));
    assert.equal(table.scrollLeft, startLeft);
    assert.equal(table.scrollTop, 50);
    assert.equal(document.activeElement.id, `inbox-${index + 1}:4`);
  });
}
