const test = require("node:test");
const assert = require("node:assert/strict");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");
const { load: loadRoute } = require("./task-route-loader.cjs");
const { loadSource } = require("./helpers/loadModule.cjs");
const { CommandMode } = loadRoute("src/models/enums.ts", {});

test("Kanban bulk bar reuses working quick actions and clickable Esc", () => {
  const ui = mount();
  const calls = [];
  let processing = false;
  let count = 2;
  const load = loader({
    "@/hooks/useFlag": { useFlag: (key) => key !== "htpr-9005-lightning-door" },
    "@/lib/contexts/Kanban/BulkSelectionContext": { useKanbanBulkSelection: () => ({
      selectedCount: count, failedIds: new Set(), isProcessing: processing,
      archiveSelected: async () => calls.push("archive"),
      openBulkCommand: mode => calls.push(mode ?? "actions"), clearSelection: () => calls.push("clear"),
    }) },
    "@/lib/contexts/MyTasks/BulkSelectionContext": { useMyTasksBulkSelection: () => { throw new Error("My Tasks context must not be used by Kanban"); } },
  });
  const Bar = load("src/components/PageComponents/Kanban/KanbanHomepageComponents/KanbanBulkActionBar.tsx").default;
  const render = () => ui.render(React.createElement(Bar));
  try {
    render();
    const buttons = [...ui.container.querySelectorAll("button")];
    assert.deepEqual(buttons.map(button => button.getAttribute("aria-label") || button.textContent),
      ["Archive selected", "Assign selected", "Label selected", "Move selected", "Open actions", "Esc"]);
    for (const button of buttons) React.act(() => button.click());
    assert.deepEqual(calls, ["archive", CommandMode.OpenAssignModal, CommandMode.LabelModal,
      CommandMode.MoveToColumn, "actions", "clear"]);
    assert.equal(ui.container.querySelectorAll("svg").length, 4);
    processing = true;
    render();
    assert.equal(ui.container.querySelector('button[aria-label="Archive selected"]')?.disabled, true);
    assert.equal([...ui.container.querySelectorAll("button")].find(button => button.textContent === "Open actions").disabled, true);
    count = 0;
    render();
    assert.equal(ui.container.innerHTML, "");
  } finally { ui.close(); }
});

for (const mobile of [false, true]) {
  test(`bulk bar footer clearance: phone ${mobile}`, () => {
    const ui = mount();
    const load = loader({
      "@/hooks/useFlag": { useFlag: (key) => key !== "htpr-9005-lightning-door" },
      "@/lib/contexts/MyTasks/BulkSelectionContext": { useMyTasksBulkSelection: () => { throw new Error("My Tasks context must not be used by Kanban"); } },
      "@/lib/contexts/Kanban/BulkSelectionContext": { useKanbanBulkSelection: () => ({
        selectedCount: 2, failedIds: new Set(), isProcessing: false,
        archiveSelected: async () => {}, openBulkCommand: () => {}, clearSelection: () => {},
      }) },
    });
    const Bar = load("src/components/PageComponents/Kanban/KanbanHomepageComponents/KanbanBulkActionBar.tsx").default;
    const { MobileViewContext } = load("src/lib/contexts/mobileContext.tsx");
    try {
      for (const visible of [true, false]) {
        if (visible) document.documentElement.style.setProperty("--quick-tips-clearance", "46px");
        else document.documentElement.style.removeProperty("--quick-tips-clearance");
        ui.render(React.createElement(MobileViewContext.Provider, { value: mobile }, React.createElement(Bar)));
        const bar = ui.container.querySelector('[role="status"]');
        if (mobile) {
          assert.equal(bar.style.bottom, "calc(var(--mobile-dock-h, 0px) + 16px + env(safe-area-inset-bottom))");
          assert.match(bar.className, /inset-x-2 z-menu/);
        } else {
          assert.equal(bar.style.bottom, "var(--quick-tips-clearance, 20px)");
          assert.match(bar.className, /bottom-5/);
          const bottom = document.documentElement.style.getPropertyValue("--quick-tips-clearance") || bar.style.bottom.match(/, (\d+px)/)[1];
          assert.equal(bottom, visible ? "46px" : "20px");
        }
      }
    } finally { ui.close(); }
  });
}

test("shortcut footer publishes measured clearance, tracks resize and scrollbar offsets, and clears on dismissal", () => {
  const fs = require("node:fs");
  const ts = require("typescript");
  const { root } = require("./helpers/htpr-7260-ui.cjs");
  const source = fs.readFileSync(`${root}/src/components/Global/BottomSettings_QuickTips.tsx`, "utf8");
  const ast = ts.createSourceFile("footer.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const tips = ast.statements.find(node => ts.isVariableStatement(node) && node.declarationList.declarations[0].name.getText(ast) === "TipsComp").getText(ast);
  const ui = mount();
  let height = 38;
  let scroll = false;
  let updateHeight;
  let disconnected = 0;
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const originalObserver = global.ResizeObserver;
  HTMLElement.prototype.getBoundingClientRect = () => ({ height });
  global.ResizeObserver = class {
    constructor(callback) { updateHeight = callback; }
    observe() {}
    disconnect() { disconnected++; }
  };
  const Footer = loadSource(`${tips}\nmodule.exports = { TipsComp };`, { "react/jsx-runtime": require("react/jsx-runtime") }, { tsx: true, globals: {
    React, useRef: React.useRef, useEffect: React.useEffect, useDeviceContext: () => false, usePathname: () => "/project-15",
    useHypertasksRecoilStates: () => ({ toggleShowCommands() {} }),
    useAiChatMainContentLayout: () => ({ mainContentWidth: "100%" }),
    useRecoilState: () => [scroll, () => {}], isXScrollOnKanbanAtom: {},
    KBDElement: ({ content }) => React.createElement("kbd", null, content),
    X: props => React.createElement("button", { ...props, "aria-label": "Dismiss tips" }),
    useFlag: () => false, HTPR_9018_QUICK_TIPS_FLAG: "htpr-9018-quick-tips",
  } }).TipsComp;
  let visible = true;
  const render = (rail = false) => ui.render(visible ? React.createElement(Footer, {
    tips: [{ key: ["CTRL", "K"], hint: "command center" }], appShellRailOn: rail,
    toggleQuickTips: () => { visible = false; render(); },
  }) : null);
  const clearance = () => document.documentElement.style.getPropertyValue("--quick-tips-clearance");
  try {
    render();
    assert.equal(document.documentElement.style.getPropertyValue("--quick-tips-h"), "38px");
    assert.equal(clearance(), "calc(38px + calc(0px + var(--notif-banner-h, 0px)) + 8px)");
    height = 42;
    React.act(() => updateHeight());
    assert.equal(clearance(), "calc(42px + calc(0px + var(--notif-banner-h, 0px)) + 8px)");
    scroll = true;
    render();
    assert.equal(clearance(), "calc(42px + calc(12px + var(--notif-banner-h, 0px)) + 8px)");
    render(true);
    assert.equal(clearance(), "calc(42px + calc(0px + var(--notif-banner-h, 0px)) + 8px)");
    height = 0;
    React.act(() => updateHeight());
    assert.equal(clearance(), "20px");
    height = 38;
    React.act(() => updateHeight());
    React.act(() => ui.container.querySelector('[aria-label="Dismiss tips"]').click());
    assert.equal(clearance(), "");
    assert.equal(document.documentElement.style.getPropertyValue("--quick-tips-h"), "");
    assert.equal(disconnected, 3);
  } finally {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
    if (originalObserver) global.ResizeObserver = originalObserver;
    else delete global.ResizeObserver;
    ui.close();
  }
});
