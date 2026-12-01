const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const flagKey = "htpr-9829-board-mobile-layout-stability";
const flag = loadModule(`src/lib/flags/definitions/${flagKey}.ts`);
const { estimatedTaskCardHeight } = loadModule("src/lib/boardStartup/taskCardHeight.ts");
const dock = loadModule("src/components/Global/mobileDockHeight.ts");

test("the flag starts with owner and QA", () => {
  assert.equal(flag.default.key, flagKey);
  assert.equal(flag.default.defaultMode, "OWNER_AND_QA");
});

test("loading card height matches the progressive placeholder estimate", () => {
  assert.equal(estimatedTaskCardHeight(), 76);
  assert.equal(estimatedTaskCardHeight({ title: "Plain" }), 76);
  assert.equal(estimatedTaskCardHeight({ dueDate: "2026-12-01" }), 104);
  assert.equal(estimatedTaskCardHeight({ subTasks: [{}, {}] }), 124);
  assert.equal(estimatedTaskCardHeight({ priority: "High", subTasks: [{}, {}, {}, {}, {}] }), 176);
  assert.match(
    read("src/components/PageComponents/Kanban/KanbanTaskComponents/ProgressiveTaskPlaceholder.tsx"),
    /return 76 \+ \(hasMetadata \? 28 : 0\) \+ subtaskRows \* 24;/,
  );
});

function taskSkeleton() {
  const file = "src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx";
  const source = ts.createSourceFile("section.tsx", read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declaration = source.statements.find((statement) => ts.isVariableStatement(statement) &&
    statement.declarationList.declarations.some((item) => item.name.getText(source) === "TaskSkeleton"));
  const code = ts.transpileModule(`${declaration.getText(source)}\nexport default TaskSkeleton;`, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function("require", "exports", code)(require, exports);
  return exports.default;
}

test("flag on, skeleton cards take the real card height instead of 100px", () => {
  const Skeleton = taskSkeleton();
  const off = renderToStaticMarkup(React.createElement(Skeleton));
  assert.match(off, /min-h-\[100px\]/);
  const on = renderToStaticMarkup(React.createElement(Skeleton, { minHeight: 76 }));
  assert.doesNotMatch(on, /min-h-\[100px\]/);
  assert.match(on, /min-height:76px/);
  const section = read("src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx");
  assert.match(section, /minHeight=\{stableCardHeight \? estimatedTaskCardHeight\(task\) : undefined\}/);
});

test("flag on, the board view tabs stay on one scrollable row", () => {
  const bar = read("src/components/PageComponents/Kanban/HeaderComponents/ViewTabsBar.tsx");
  assert.match(bar, /singleRow \? 'min-h-\[36px\] flex-nowrap overflow-x-auto scrollbar-none' : 'flex-wrap'/);
  assert.match(bar, /singleRow && 'shrink-0'/);
  assert.match(bar, /\{!wrapsRail && canScrollRight && \(/);
});

test("the dock fallback matches the phone tab bar height", () => {
  const tabBar = read("src/components/Global/MobileTabBar.tsx");
  assert.match(tabBar, /border-t border-border-light-gray-thin/);
  assert.match(tabBar, /pb-\[env\(safe-area-inset-bottom\)\]/);
  assert.match(tabBar, /className="flex h-16 items-stretch"/);
  assert.equal(dock.MOBILE_PRIMARY_DOCK_FALLBACK_HEIGHT, "calc(65px + env(safe-area-inset-bottom, 0px))");
});

function fabBottom({ enabled, pathname }) {
  const Fab = loadModule("src/components/Global/MobileFloatingActionButton.tsx", {
    "next/navigation": { usePathname: () => pathname },
    "@/hooks/useFlag": { useFlag: (key) => key === flagKey && enabled },
  }).default;
  const html = renderToStaticMarkup(React.createElement(Fab, { ariaLabel: "Create task", icon: null, onClick: () => {} }));
  return html.match(/bottom:([^;"]+)/)[1];
}

test("flag on, phone buttons start above the dock on dock routes", () => {
  const reserved = "calc(var(--mobile-dock-h, calc(65px + env(safe-area-inset-bottom, 0px))) + 16px + env(safe-area-inset-bottom))";
  const plain = "calc(var(--mobile-dock-h, 0px) + 16px + env(safe-area-inset-bottom))";
  assert.equal(fabBottom({ enabled: true, pathname: "/project" }), reserved);
  assert.equal(fabBottom({ enabled: true, pathname: "/calendar" }), reserved);
  assert.equal(fabBottom({ enabled: true, pathname: "/inbox" }), plain);
  assert.equal(fabBottom({ enabled: false, pathname: "/project" }), plain);
});

test("flag on, phone search reserves the chip row and hides suggestions until placed", () => {
  const search = read("src/app/search/SearchChipsInput.tsx");
  assert.match(search, /stableMobileLayout && mobileOverlay \? \{ visibility: 'hidden' \} : undefined/);
  assert.match(search, /\$\{stableMobileLayout \? "min-h-\[44px\]" : "min-h-10"\}/);
});
