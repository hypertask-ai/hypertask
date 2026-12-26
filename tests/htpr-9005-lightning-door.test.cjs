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
];

test("HTPR-9005 flag is an Owner + QA improvement with small release risk", () => {
  const definition = require("./helpers/flag-files.cjs").definitions().find((item) => item.key === FLAG);
  assert.ok(definition, "flag definition exists");
  assert.equal(definition.kind, "improvement");
  assert.equal(definition.defaultMode, "OWNER_AND_QA");
  assert.equal(definition.releaseRisk.risk, "small");
  assert.ok(definition.releaseRisk.reason.length > 0);
});

test("every UI file that owns a lightning door gates it directly on the flag in JSX", () => {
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

  const customLabel = render(true, { variant: "bar", ariaLabel: "Board menu" });
  assert.match(customLabel.html, /aria-label="Board menu"/);
  assert.doesNotMatch(customLabel.html, /aria-label="Commands"/);

  assert.equal(render(false, { variant: "bar" }).html, "");
});

test("each command door caller names the command surface it opens", () => {
  const expected = [
    ["src/components/Global/MobileTopBarActions.tsx", 'ariaLabel="Commands"'],
    ["src/components/PageComponents/Kanban/HeaderComponents/ShellViewControls.tsx", 'ariaLabel="Board menu"'],
    ["src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CommentOptions.tsx", 'ariaLabel="Comment commands"'],
    ["src/components/Global/BottomSettings_QuickTips.tsx", 'ariaLabel="Quick commands"'],
    ["src/components/PageComponents/Kanban/KanbanHomepageComponents/KanbanBulkActionBar.tsx", 'ariaLabel="Bulk commands"'],
  ];
  for (const [file, label] of expected) {
    assert.ok(read(file).includes(label), `${file} passes ${label}`);
  }
});

test("the ticket header door keeps the 20px desktop layout footprint and region names", () => {
  const { default: HTCButton } = loadModule("src/components/PageComponents/TaskDetail/TaskOptions/HTCButton.tsx", {
    "react": React,
    "next/image": { default: "Image" },
    "@/components/Common/Tooltip": { default: () => null },
    "@/components/Common/CommandDoorButton": {
      default: (props) => React.createElement("button", {
        "data-door": props.variant,
        "data-class": props.className,
        "aria-label": props.ariaLabel,
      }),
    },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/lib/state": { useRecoilState: () => [null, () => {}] },
    "@/store": { showCommandsAtom: "showCommands" },
    "@/models/enums": { CommandMode: { Command: "Command" } },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/hooks/MultiPages/HTC/useDarkMode": { default: () => ({ effectiveTheme: "light" }) },
    "@/hooks/useFlag": { useFlag: () => true },
    "@/lib/flags/definitions/htpr-9005-lightning-door": { HTPR_9005_LIGHTNING_DOOR_FLAG: FLAG },
  });

  const desktop = renderToStaticMarkup(React.createElement(HTCButton, {}));
  assert.match(desktop, /aria-label="Task commands"/);
  assert.match(desktop, /data-class="-m-1\.5 text-text-light-gray hover:text-white-black"/);

  const card = renderToStaticMarkup(React.createElement(HTCButton, { isKanban: true }));
  assert.match(card, /aria-label="Card commands"/);
  assert.doesNotMatch(card, /-m-1\.5/);
});

test("the phone ticket header renders no duplicate lightning door", () => {
  const mobileContext = React.createContext(false);
  const { default: TaskOptions } = loadModule("src/components/PageComponents/TaskDetail/TaskOptions/TaskOptions.tsx", {
    "react": React,
    "@/lib/contexts/TaskDetail/TaskProvider": {
      useTaskContext: () => ({ currentTask: { _count: { notifications: 1 } }, currentItemInTasksPlaylist: [] }),
    },
    "@/lib/contexts/mobileContext": { MobileViewContext: mobileContext },
    "@/lib/taskDetailArchiveActions": { getTaskDetailHeaderActions: () => ["archive"] },
    "@/hooks/Task Detail/useArchiveAndNavigate": { default: () => ({ markAsDone() {}, navigateToNextTask() {}, navigateToPreviousTask() {} }) },
    "./MarkTaskAsDone": { default: () => React.createElement("span", { "data-action": "done" }) },
    "./ArchiveTaskNotifications": { default: () => React.createElement("span", { "data-action": "archive-notification" }) },
    "./RemindMeTaskDetail": { default: () => React.createElement("span", { "data-action": "remind" }) },
    "./ShareTaskButton": { default: () => React.createElement("span", { "data-action": "share" }) },
    "./HTCButton": { default: () => React.createElement("span", { "data-action": "lightning-door" }) },
    "../PhoneTicket/PhoneTicketBar": { default: ({ children }) => children },
    "../TaskMovement": { default: () => React.createElement("span", { "data-action": "navigation" }) },
    "@/hooks/useFlag": { useFlag: () => true },
    "@/lib/flags/definitions/htpr-9005-lightning-door": { HTPR_9005_LIGHTNING_DOOR_FLAG: FLAG },
  });

  const mobile = renderToStaticMarkup(
    React.createElement(mobileContext.Provider, { value: true }, React.createElement(TaskOptions, {})),
  );
  assert.match(mobile, /data-action="share"/);
  assert.match(mobile, /data-action="done"/);
  assert.doesNotMatch(mobile, /data-action="lightning-door"/);

  const desktop = renderToStaticMarkup(React.createElement(TaskOptions, {}));
  assert.match(desktop, /data-action="lightning-door"/);
});

test("the comment action door keeps its hit box without growing the comment row", () => {
  const source = read("src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CommentOptions.tsx");
  assert.match(source, /<div className="relative -my-1 flex h-6 w-6 items-center justify-center">\s*<CommandDoorButton[\s\S]*?ariaLabel="Comment commands"/);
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
