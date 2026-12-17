const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");
const FLAG = "htpr-9005-lightning-door";

const changedUiFiles = [
  "src/components/Common/CommandDoorButton.tsx",
  "src/components/Global/BottomSettings_QuickTips.tsx",
  "src/components/Global/MobileTopBarActions.tsx",
  "src/components/PageComponents/Kanban/HeaderComponents/ShellViewControls.tsx",
  "src/components/PageComponents/Kanban/KanbanHomepageComponents/KanbanBulkActionBar.tsx",
  "src/components/PageComponents/Kanban/KanbanTaskComponents/TaskTopRow.tsx",
  "src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CommentOptions.tsx",
  "src/components/PageComponents/TaskDetail/TaskOptions/HTCButton.tsx",
  "src/components/PageComponents/TaskDetail/TaskOptions/TaskOptions.tsx",
];

test("HTPR-9005 flag is an Owner + QA improvement with small release risk", () => {
  const definition = require("./helpers/flag-files.cjs").definitions().find((item) => item.key === FLAG);
  assert.ok(definition, "flag definition exists");
  assert.equal(definition.kind, "improvement");
  assert.equal(definition.defaultMode, "OWNER_AND_QA");
  assert.equal(definition.releaseRisk.risk, "small");
  assert.ok(definition.releaseRisk.reason.length > 0);
});

test("every changed UI file gates its door directly on the flag in JSX", () => {
  for (const file of changedUiFiles) {
    const source = read(file);
    assert.match(source, /useFlag\(HTPR_9005_LIGHTNING_DOOR_FLAG\)/, `${file} reads the flag`);
    assert.match(source, /lightningDoorEnabled\s*\?|if\s*\(lightningDoorEnabled\)/, `${file} branches in JSX on the flag variable`);
  }
});

test("the shared lightning door uses 16/24 items, 18/32 bars, 4px corners and Commands Ctrl K tooltip", () => {
  const render = (enabled, props = {}) => {
    let tooltip;
    const { default: CommandDoorButton } = loadModule("src/components/Common/CommandDoorButton.tsx", {
      "@/hooks/useFlag": { useFlag: () => enabled },
      "@/lib/flags/definitions/htpr-9005-lightning-door": { HTPR_9005_LIGHTNING_DOOR_FLAG: FLAG },
      "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
      "@/utils/undoActions/helperFuncs": { cn: (...values) => values.filter(Boolean).join(" ") },
      "./Tooltip": {
        default: (expected) => {
          tooltip = expected;
          return React.createElement("span", { "data-tooltip": expected.text, "data-keys": expected.keyCombination.join("+") });
        },
      },
      "lucide-react": {
        Zap: (expected) => React.createElement("svg", {
          "data-zap": "true",
          "data-size": String(expected.size),
          "data-stroke": String(expected.strokeWidth),
        }),
      },
    });
    const html = renderToStaticMarkup(React.createElement(CommandDoorButton, { onClick() {}, ...props }));
    return { html, tooltip };
  };

  const bar = render(true, { variant: "bar" });
  assert.match(bar.html, /rounded-\[4px\]/);
  assert.match(bar.html, /data-zap="true" data-size="18" data-stroke="1.75"/);
  assert.match(bar.html, /class="flex shrink-0 items-center justify-center h-8 w-8"/);
  assert.match(bar.html, /aria-label="Commands"/);
  assert.equal(bar.tooltip.text, "Commands");
  assert.deepEqual(bar.tooltip.keyCombination, ["CTRL", "K"]);

  const item = render(true, { variant: "item", hiddenUntilHover: true });
  assert.match(item.html, /data-zap="true" data-size="16" data-stroke="1.75"/);
  assert.match(item.html, /class="flex shrink-0 items-center justify-center h-6 w-6"/);
  assert.match(item.html, /opacity-0 group-hover:opacity-100/);
  assert.match(item.html, /rounded-\[4px\]/);

  const labeled = render(true, { variant: "bar", label: "Commands" });
  assert.match(labeled.html, />Commands<\/span>/);

  assert.equal(render(false, { variant: "bar" }).html, "");
});

test("bulk bar has no purple accent in the flag-on door and AI chat and My Tasks keep their menus", () => {
  const bulk = read("src/components/PageComponents/Kanban/KanbanHomepageComponents/KanbanBulkActionBar.tsx");
  const onBranch = bulk.slice(bulk.indexOf("lightningDoorEnabled ?"), bulk.indexOf(") : (", bulk.indexOf("lightningDoorEnabled ?")));
  assert.doesNotMatch(onBranch, /purple/i);
  for (const untouched of ["src/components/AI_CHAT/ChatHeader.tsx", "src/components/PageComponents/MyTasks/MyTasksBulkActionBar.tsx"]) {
    const source = read(untouched);
    assert.doesNotMatch(source, /HTPR_9005|htpr-9005-lightning-door/, `${untouched} is untouched`);
  }
});
