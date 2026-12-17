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
const commandMode = new Proxy({}, { get: (_target, name) => (typeof name === "string" ? name : undefined) });
const { getTaskCommands } = loadModule("src/components/Modals/commands/HTC/taskCommands.ts", {
  "@/models/enums": { CommandMode: commandMode }, "@/models/model": {}, "./HTCTypes": {},
  "@/lib/shortcuts/shareTaskShortcuts": { shareTaskShortcutKeys: () => [] },
});

const doorFiles = [
  "src/components/PageComponents/Kanban/TableView/TableTaskRow.tsx",
  "src/components/Common/TaskRowComponents/TaskListRow.tsx",
  "src/components/notifications/NotificationRow.tsx",
  "src/app/search/SearchComp.tsx",
  "src/app/pages/PagesListScreen.tsx",
  "src/app/agents/AgentsRegister.tsx",
];
const rightClickFiles = [
  "src/components/PageComponents/Kanban/KanbanTaskComponents/KanbanTaskCard.tsx",
  "src/components/PageComponents/Kanban/TableView/TableTaskRow.tsx",
  "src/components/Common/TaskRowComponents/TaskListRow.tsx",
  "src/components/notifications/NotificationRow.tsx",
  "src/app/search/SearchComp.tsx",
  "src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CommentsContainer.tsx",
];

test("HTPR-9011 reuses the shared lightning door flag without adding a second flag", () => {
  assert.equal(fs.existsSync(path.join(root, "src/lib/flags/definitions/htpr-9011-lightning-rows.ts")), false);
  for (const file of [...doorFiles, ...rightClickFiles]) {
    const source = read(file);
    assert.match(source, /useFlag\(HTPR_9005_LIGHTNING_DOOR_FLAG\)/, `${file} reads the shared flag`);
    assert.match(source, /lightningDoorEnabled\s*\?/, `${file} branches on the flag`);
  }
});

test("every listed row renders the shared 16/24 lightning door behind the flag", () => {
  for (const file of doorFiles) {
    const source = read(file);
    assert.match(source, /<RowCommandDoor/, `${file} renders RowCommandDoor`);
    assert.match(source, /lightningDoorEnabled\s*\?\s*\(/, `${file} renders the door only when the flag is on`);
    assert.match(source, /<RowCommandDoor[\s\S]{0,220}onClick=/, `${file} wires the door click`);
  }
});

test("board cards, task rows and comments open Ctrl+K on right-click only when the flag is on", () => {
  for (const file of rightClickFiles) {
    const source = read(file);
    assert.match(source, /onContextMenu=\{lightningDoorEnabled \?/, `${file} gates right-click on the flag`);
    assert.match(source, /preventDefault\(\)/, `${file} prevents the browser menu`);
  }
  const swipe = read("src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/SwipeableCommentRow.tsx");
  assert.match(swipe, /onContextMenu\?\.\(\)/);
  const container = read("src/components/Common/TaskRowComponents/TaskRowContainer.tsx");
  assert.match(container, /onContextMenu=\{onContextMenu\}/);
  const taskTopRow = read("src/components/PageComponents/Kanban/KanbanTaskComponents/TaskTopRow.tsx");
  assert.match(taskTopRow, /isMbl \|\| hover/);
});

test("RowCommandDoor renders the shared item CommandDoorButton and opens commands for the item", () => {
  const calls = [];
  const stubs = {
    "@/models/enums": { CommandMode: { Command: "Command" } },
    "@/lib/state": { useRecoilState: (atom) => [null, (value) => calls.push([atom, value])] },
    "@/store": { activeItemAtom: "active", inViewObjectAtom: "inView", showCommandsAtom: "show" },
    "./CommandDoorButton": {
      default: (props) => React.createElement("button", {
        "data-variant": props.variant,
        "data-hidden": String(props.hiddenUntilHover),
        "aria-label": props.ariaLabel,
        onClick: props.onClick,
      }),
    },
  };
  const { RowCommandDoor, useOpenTaskCommands, useOpenCommandMenu } = loadModule(
    "src/components/Common/RowCommandDoor.tsx",
    stubs,
  );
  const row = renderToStaticMarkup(React.createElement(RowCommandDoor, { onClick() {} }));
  assert.match(row, /data-variant="item"/);
  assert.match(row, /data-hidden="true"/);
  assert.match(row, /aria-label="Row commands"/);
  assert.doesNotMatch(row, /aria-label="Commands"/);

  let openTaskCommands;
  let openCommandMenu;
  const task = {
    id: 42,
    projectId: 7,
    sectionId: 3,
    ticketNumber: "HTPR-7",
    section: "Todo",
    title: "Lightning rows",
  };
  const Harness = () => {
    openTaskCommands = useOpenTaskCommands(task);
    openCommandMenu = useOpenCommandMenu();
    return null;
  };
  const rowTask = {
    taskId: 42, projectId: 7, sectionId: 3, taskOptions: {
      isApple: false, isArchived: false, hasNotifications: false, isKanban: true, isMyTasks: true,
      hasSubtasks: false, hasParent: false, isStarred: false, timeTrackingEnabled: false,
    },
  };
  renderToStaticMarkup(React.createElement(Harness));
  openTaskCommands();
  assert.deepEqual(calls, [
    ["active", 42],
    ["inView", {
      taskId: 42,
      taskProjectId: 7,
      sectionId: 3,
      sectionTitle: "Todo",
      taskTitle: "Lightning rows",
      taskTicketNumber: "HTPR-7",
    }],
    ["show", { show: true, mode: "Command", rowTask }],
  ]);
  calls.length = 0;
  openTaskCommands(2);
  assert.deepEqual(calls[2], ["show", { show: true, mode: "Command", rowTask, commentIndex: 2 }]);
  calls.length = 0;
  openCommandMenu();
  assert.deepEqual(calls, [["show", { show: true, mode: "Command" }]]);
  const keys = getTaskCommands({
    context: "Task",
    task: { taskId: rowTask.taskId, projectId: rowTask.projectId, sectionId: rowTask.sectionId },
    taskOptions: rowTask.taskOptions,
  }).commandLists.map((command) => command.key);
  assert.ok(keys.includes("moveToColumn") && keys.includes("archiveTask"));
  const stateSource = read("src/components/useCommandsState.ts");
  assert.match(stateSource, /rowTask[\s\S]{0,300}context: "Task" as const/);
  assert.match(stateSource, /!showCommands\.show && rowTask/);
});

test("feature map documents the new rows and right-click menu", () => {
  const map = read(".claude/skills/verify-qa/reference/feature-map/command-palette.md");
  assert.match(map, /lightning-rows-context-menu/);
  for (const file of [
    "src/components/Common/RowCommandDoor.tsx",
    "src/components/notifications/NotificationRow.tsx",
    "src/app/search/SearchComp.tsx",
    "src/app/pages/PagesListScreen.tsx",
    "src/app/agents/AgentsRegister.tsx",
  ]) {
    assert.match(map, new RegExp(file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.equal(FLAG, "htpr-9005-lightning-door");
});
