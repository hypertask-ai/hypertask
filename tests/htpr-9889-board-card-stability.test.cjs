const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const flagKey = "htpr-9889-board-card-stability";
const flag = loadModule(`src/lib/flags/definitions/${flagKey}.ts`);
const { fittedTaskCardHeight, estimatedTaskCardHeight } = loadModule("src/lib/boardStartup/taskCardHeight.ts");
const { DEFAULT_CARD_PARTS, EMPTY_CARD_PARTS } = loadModule("src/lib/kanban/cardParts.ts");

const priorityOnly = { ...EMPTY_CARD_PARTS, priority: true };
const layout = (isMobile, parts = priorityOnly, collapseEmptyRow = true, subtaskSetting = "Flattened_Card") =>
  ({ parts, isMobile, collapseEmptyRow, subtaskSetting });
const task = (title, extra = {}) => ({ title, ticketNumber: "HTPR-1", ...extra });

test("the bugfix flag is on for everyone", () => {
  assert.equal(flag.default.key, flagKey);
  assert.equal(flag.default.kind, "bugfix");
  assert.equal(flag.default.defaultMode, "EVERYONE");
  assert.equal(flag.default.releaseRisk.risk, "small");
});

test("loading cards take the height live production draws for the same card", () => {
  assert.equal(fittedTaskCardHeight(task("[qa-runner] board drive 1795118424488"), layout(false)), 36);
  assert.equal(fittedTaskCardHeight(task("HTPR-9754 repro escape after create 1796208415396"), layout(false)), 54);
  assert.equal(fittedTaskCardHeight(task("HTPR-9028 QA writer pasted url", { priority: "High" }), layout(false)), 64);
  assert.equal(fittedTaskCardHeight(task("zzother hidden middle"), layout(true)), 38);
  assert.equal(fittedTaskCardHeight(task("HTPR-9754 repro escape after create 1796208415396"), layout(true)), 56);
  assert.equal(fittedTaskCardHeight(task("Parent shown", { priority: "High", parentTask: { id: 2 } }), layout(false)), 98);
  assert.equal(fittedTaskCardHeight(task("Parent hidden", { parentTask: { id: 2 } }), layout(false, priorityOnly, true, "None")), 36);
});

test("loading cards follow the card parts the person shows", () => {
  const assigned = task("Short", { assignees: [{ id: 1 }], priority: "High" });
  assert.equal(fittedTaskCardHeight(assigned, layout(false, DEFAULT_CARD_PARTS)), 64);
  assert.equal(fittedTaskCardHeight(task("Short"), layout(false, DEFAULT_CARD_PARTS)), 60);
  assert.equal(fittedTaskCardHeight(assigned, layout(false, EMPTY_CARD_PARTS)), 36);
  const subTasks = task("Short", { subTasks: [{ id: 3 }, { id: 4 }] });
  assert.equal(fittedTaskCardHeight(subTasks, layout(false, { ...EMPTY_CARD_PARTS, subTasks: true }, true, "Card")), 100);
});

test("an empty top row still takes its place until the card row collapse ships", () => {
  assert.equal(fittedTaskCardHeight(task("Short"), layout(false, EMPTY_CARD_PARTS, false)), 60);
  assert.equal(fittedTaskCardHeight(task("Short"), layout(true, EMPTY_CARD_PARTS, false)), 46);
});

test("long and multi-line titles reserve one row per wrapped line", () => {
  assert.equal(fittedTaskCardHeight(task("a".repeat(80)), layout(false)), 72);
  assert.equal(fittedTaskCardHeight(task("first\nsecond"), layout(true)), 56);
});

function placeholderMinHeight(props) {
  const Placeholder = loadModule("src/components/PageComponents/Kanban/KanbanTaskComponents/ProgressiveTaskPlaceholder.tsx", {
    "next/link": { __esModule: true, default: ({ children, prefetch, ...rest }) => React.createElement("a", rest, children) },
  }).default;
  const provided = { innerRef: () => {}, draggableProps: { style: {} }, dragHandleProps: {} };
  const html = renderToStaticMarkup(React.createElement(Placeholder, {
    task: { id: 1, projectId: 2, uniqueIndex: 3, title: "Plain" }, provided, onReveal: () => {}, onOpen: () => {}, ...props,
  }));
  return html.match(/min-height:([^;"]+)/)[1];
}

test("the progressive placeholder uses the fitted height and the shared estimate otherwise", () => {
  assert.equal(placeholderMinHeight({ minHeight: 36 }), "36px");
  assert.equal(placeholderMinHeight({}), `${estimatedTaskCardHeight({ title: "Plain" })}px`);
});

test("flag on, the column sizes skeletons and placeholders from the fitted height", () => {
  const section = read("src/components/PageComponents/Kanban/KanbanSectionComponents/section.tsx");
  assert.match(section, /const fittedCardHeight = useFlag\(HTPR_9889_BOARD_CARD_STABILITY_FLAG\);/);
  assert.match(section, /const cardParts = useCardParts\(\) \?\? EMPTY_CARD_PARTS;/);
  assert.match(section, /fittedCardHeight\s+\? fittedTaskCardHeight\(task, cardLayout\)\s+: stableCardHeight/);
  assert.match(section, /minHeight=\{fittedCardHeight \? fittedTaskCardHeight\(task, cardLayout\) : undefined\}/);
});
