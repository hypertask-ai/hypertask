const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const homepage = ts.createSourceFile(
  "Homepage.tsx",
  fs.readFileSync(
    path.join(root, "src/components/PageComponents/Kanban/KanbanHomepageComponents/Homepage.tsx"),
    "utf8",
  ),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);

const boardAttributes = () => {
  let found;
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node)) {
      const attributes = Object.fromEntries(
        node.attributes.properties.filter(ts.isJsxAttribute).map((item) => [item.name.getText(), item.initializer]),
      );
      if (attributes.id?.text === "sectionsContainer") found = attributes;
    }
    ts.forEachChild(node, visit);
  };
  visit(homepage);
  return found;
};

const boardProp = (name, state) => {
  const scope = {
    BOARD_OVERVIEW_SCALE: 0.5,
    mobileBoardOverviewWidth: 1236,
    mobileBoardZoomedOut: false,
    reservesColumns: true,
    _mbl: false,
    appShellRailOn: true,
    visibleSectionCount: 4,
    sectionsToDisplay: [{}, {}, {}, {}],
    reservedColumnTracks: (...args) =>
      loadModule("src/lib/boardStartup/columnTracks.ts").reservedColumnTracks(...args),
    ...state,
  };
  return new Function(...Object.keys(scope), `return (${boardAttributes()[name].expression.getText()});`)(
    ...Object.values(scope),
  );
};

const columns = (state) => boardProp("style", state)?.gridTemplateColumns;

test("the desktop board has one track for every visible column before the columns arrive", () => {
  assert.equal(columns({ visibleSectionCount: 4 }), "repeat(4, minmax(280px, 535px))");
  assert.equal(columns({ visibleSectionCount: 1, appShellRailOn: false }), "repeat(1, minmax(322px, 535px))");
});

test("reserved tracks have the same size as tracks the grid adds later", () => {
  for (const appShellRailOn of [true, false]) {
    const added = boardProp("className", { appShellRailOn }).match(/auto-cols-\[minmax\((\d+px),(\d+px)\)\]/);
    assert.equal(columns({ appShellRailOn }), `repeat(4, minmax(${added[1]}, ${added[2]}))`);
  }
});

test("a board without visible columns, a phone and the switch turned off reserve nothing", () => {
  assert.equal(columns({ visibleSectionCount: 0 }), undefined);
  assert.equal(columns({ _mbl: true, appShellRailOn: false }), undefined);
  assert.equal(columns({ reservesColumns: false }), undefined);
});
