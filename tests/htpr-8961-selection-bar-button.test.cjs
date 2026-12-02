const test = require("node:test");
const assert = require("node:assert/strict");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

function openActionsButton() {
  const ui = mount();
  const load = loader({
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/contexts/Kanban/BulkSelectionContext": { useKanbanBulkSelection: () => ({
      selectedCount: 2, failedIds: new Set(), isProcessing: false,
      archiveSelected: async () => {}, openBulkCommand: () => {}, clearSelection: () => {},
    }) },
  });
  const Bar = load("src/components/PageComponents/Kanban/KanbanHomepageComponents/KanbanBulkActionBar.tsx").default;
  try {
    ui.render(React.createElement(Bar));
    return [...ui.container.querySelectorAll("button")].find(button => button.textContent === "Open actions").className;
  } finally { ui.close(); }
}

test("HTPR-8961: Open actions uses the neutral filled button", () => {
  const className = openActionsButton();
  assert.match(className, /\bbg-white-black\b/);
  assert.match(className, /\btext-white-black-inverted\b/);
  assert.match(className, /\brounded-\[4px\]/);
  assert.doesNotMatch(className, /hypertasks-purple/);
});
