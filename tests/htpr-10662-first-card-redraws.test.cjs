const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const React = require("react");
const ts = require("typescript");
const { loadModule, loadSource, root } = require("./helpers/loadModule.cjs");

const { window } = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/project?id=15" });
globalThis.window = window;
globalThis.document = window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = require("react-dom/client");

const section = ts.createSourceFile(
  "section.tsx",
  fs.readFileSync(path.join(root, "src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx"), "utf8"),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);

const openTaskHandler = () => {
  let found;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === "openTask") found = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(section);
  const names = ["useCallback", "useStableCallback", "setTasksPlayList", "navigateToTask", "tasksPlayList"];
  return loadSource(
    `export const useOpenTask = ({ ${names.join(", ")} }: any) => { type ITask = any; return (${found.getText()}); };`,
  ).useOpenTask;
};

const stableCallback = (...args) =>
  loadModule("src/hooks/General/useStableCallback.ts").useStableCallback(...args);

test("a first card is drawn once while the board around it keeps updating, and opens with the newest list", async () => {
  let drawn = 0;
  let card;
  const Preview = loadModule(
    "src/components/PageComponents/Kanban/KanbanTaskComponents/TaskCardPreview.tsx",
    {
      "./KanbanTaskCard": { default: (props) => { drawn += 1; card = props; return null; } },
      "./BoardCardData": { useBoardCardData: () => undefined },
    },
  ).default;
  const handler = openTaskHandler();
  const task = { id: 7, projectId: 15, uniqueIndex: 1, title: "Ticket", assignees: [] };
  const fixed = { task, project: { id: 15 }, currentSetting: "None", provided: {}, snapshot: {}, onReveal() {} };
  const opened = [];
  const Column = ({ update }) => {
    const onOpen = handler({
      useCallback: React.useCallback,
      useStableCallback: stableCallback,
      setTasksPlayList: (list) => opened.push(list),
      navigateToTask: () => opened.push(update),
      tasksPlayList: `list ${update}`,
    });
    return React.createElement(Preview, { ...fixed, onOpen });
  };
  const view = createRoot(window.document.getElementById("root"));
  for (let update = 1; update <= 5; update += 1) {
    await React.act(async () => view.render(React.createElement(Column, { update })));
  }
  assert.equal(drawn, 1);
  card.openDetail();
  assert.deepEqual(opened, ["list 5", 5]);
  await React.act(async () => view.unmount());
});
