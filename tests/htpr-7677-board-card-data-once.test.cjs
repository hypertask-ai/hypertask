const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { renderToString } = require("react-dom/server");
const query = require("@tanstack/react-query");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");
const BOARD_ID = 6859;
const OTHER_BOARD_ID = 8778;

let timerReads = [];
let draftReads = [];

const runningTimers = new Map([[1, { startedAt: "2026-10-24T10:00:00.000Z", pausedAt: null, userName: "QA" }]]);
const timeTotals = new Map([[2, { calculatedAt: "2026-10-24T10:00:00.000Z", runningTimers: [], totalSeconds: 600 }]]);

function Stub(name) {
  const component = (props) =>
    React.createElement("i", { "data-stub": name, "data-label": props?.labelValue ?? props?.startedAt ?? undefined });
  component.displayName = name;
  return component;
}

const stubModule = (name) =>
  new Proxy({ __esModule: true }, {
    get: (target, key) => (key in target ? target[key] : Stub(`${name}:${String(key)}`)),
  });

const mocks = {
  react: React,
  "react/jsx-runtime": require("react/jsx-runtime"),
  "@tanstack/react-query": query,
  axios: { __esModule: true, default: { get: () => assert.fail("custom fields must not be read for a card without values") } },
  "@/lib/state": { useRecoilValue: () => ({ id: 2343 }) },
  "@/store": { currentUserAtom: {} },
  "@/lib/agentStatus/minuteClock": { useMinuteClock: () => 0 },
  "@/lib/agentStatus/chip": { agentStatusIsFresh: () => false, agentStatusText: () => "", agentStepFor: () => "" },
  "@/lib/timeDuration": { formatElapsed: (seconds) => `${seconds}s` },
  "@/utils/undoActions/helperFuncs": { cn: (...classes) => classes.filter(Boolean).join(" ") },
  "@/lib/boardTimeTotals": { displayedBoardTimeSeconds: (total) => total?.totalSeconds ?? 0 },
  "@/hooks/General/useGetUserDrafts": {
    useGetUserDrafts: (userId) => {
      if (userId !== undefined) draftReads.push(userId);
      return { draftTaskIds: new Set([2]) };
    },
  },
  "@/hooks/Task Detail/useTimeTracking": {
    useTimerNow: () => Date.parse("2026-10-24T10:10:00.000Z"),
    useBoardRunningTimers: (projectId, options) => {
      if (options?.enabled !== false) timerReads.push(projectId);
      return { showTimeTotals: true, timers: runningTimers, timeTotals };
    },
  },
};
for (const mock of Object.values(mocks)) {
  if (typeof mock === "object" && "default" in mock) mock.__esModule = true;
}

const compiledModules = {};
function load(relative) {
  if (compiledModules[relative]) return compiledModules[relative];
  const compiled = ts.transpileModule(read(relative), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const moduleExports = {};
  compiledModules[relative] = moduleExports;
  new Function("require", "exports", compiled)((name) => {
    if (name === "./BoardCardData") return load("src/components/PageComponents/Kanban/KanbanTaskComponents/BoardCardData.tsx");
    if (name === "@/lib/kanban/cardLabels") return load("src/lib/kanban/cardLabels.ts");
    if (name in mocks) return mocks[name];
    return stubModule(name);
  }, moduleExports);
  return moduleExports;
}

const { BoardCardDataProvider, useBoardCardData } = load("src/components/PageComponents/Kanban/KanbanTaskComponents/BoardCardData.tsx");
const TaskTagsRow = load("src/components/PageComponents/Kanban/KanbanTaskComponents/TaskTagsRow.tsx").default;

const project = { id: BOARD_ID, sections: [] };
const cards = [1, 2, 3, 4, 5].map((id) => ({ id, projectId: BOARD_ID, taskLabels: [] }));
const noop = () => {};

function renderBoard(tasks) {
  timerReads = [];
  draftReads = [];
  const client = new query.QueryClient();
  const html = renderToString(
    React.createElement(query.QueryClientProvider, { client },
      React.createElement(BoardCardDataProvider, { project, enabled: true },
        tasks.map((task) =>
          React.createElement("div", { key: task.id, "data-card": task.id },
            React.createElement(TaskTagsRow, {
              task,
              project,
              setShowEstimateModal: noop,
              setShowPriorityModal: noop,
              setShowCreateLabelModal: noop,
              setShowAssignModal: noop,
              toggleDueDate: noop,
              updateActiveItemAndItemInView: noop,
              dueDate: undefined,
              priority: undefined,
              estimate: undefined,
              taskLabels: [],
            }))))));
  client.clear();
  return { html, timerReads, draftReads };
}

test("five cards share one running-timer read and one drafts read", () => {
  const { timerReads: timers, draftReads: drafts } = renderBoard(cards);
  assert.deepEqual(timers, [BOARD_ID]);
  assert.deepEqual(drafts, [2343]);
});

test("a card still draws its running timer and time total", () => {
  const { html } = renderBoard(cards);
  const badges = [...html.matchAll(/data-card="(\d)"><div[^>]*><span[^>]*>(\d+s)<\/span>/g)].map((match) => `${match[1]}:${match[2]}`);
  assert.deepEqual(badges, ["1:0s", "2:600s"]);
});

test("a card from another board on this board still reads its own board's timers", () => {
  const { timerReads: timers } = renderBoard([...cards, { id: 9, projectId: OTHER_BOARD_ID, taskLabels: [] }]);
  assert.deepEqual(timers, [BOARD_ID, OTHER_BOARD_ID]);
});

test("the shared drafts reach each card as its own Draft mark", () => {
  const DraftMark = ({ task }) => {
    const shared = useBoardCardData(task.projectId);
    return React.createElement("b", null, shared?.draftTaskIds.has(task.id) ? `draft-${task.id}` : `clean-${task.id}`);
  };
  const html = renderToString(
    React.createElement(BoardCardDataProvider, { project, enabled: true },
      cards.slice(0, 3).map((task) => React.createElement(DraftMark, { key: task.id, task }))));
  assert.equal(html, "<b>clean-1</b><b>draft-2</b><b>clean-3</b>");
});

test("the board opens once with shared card data, so cards never switch readers while it is open", () => {
  const provider = read("src/components/PageComponents/Kanban/KanbanTaskComponents/BoardCardData.tsx");
  assert.match(provider, /const \[shared\] = useState\(enabled\);/);
  const homepage = read("src/components/PageComponents/Kanban/KanbanHomepageComponents/Homepage.tsx");
  assert.match(homepage, /<BoardCardDataProvider project=\{_currentProject\} enabled>\{board\}<\/BoardCardDataProvider>/);
});

test("the card takes its Draft mark from the board and keeps its own drafts read as the fallback", () => {
  const task = read("src/components/PageComponents/Kanban/KanbanTaskComponents/task.tsx");
  assert.match(task, /return \(boardCardData\) \? \(/);
  assert.match(task, /hasDraft=\{boardCardData\.draftTaskIds\.has\(props\.task\.id\)\}/);
  assert.match(task, /<TaskContentWithOwnDrafts \{\.\.\.contentProps\} \/>/);
  assert.equal(task.match(/useGetUserDrafts\(/g).length, 1, "only the fallback reads drafts per card");
});

test("a card without custom field values sets up no custom field read", () => {
  const row = read("src/components/PageComponents/Kanban/KanbanTaskComponents/TaskTagsRow.tsx");
  assert.match(row, /\{hasCustomFieldValues && <CustomFieldChips /);
});
