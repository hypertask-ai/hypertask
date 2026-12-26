const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const { firstPaintCardCount, fittedTaskCardHeight } = loadModule("src/lib/boardStartup/taskCardHeight.ts");
const { EMPTY_CARD_PARTS } = loadModule("src/lib/kanban/cardParts.ts");

const layout = (isMobile) => ({ parts: EMPTY_CARD_PARTS, isMobile, collapseEmptyRow: true, subtaskSetting: "None" });
const cards = (count, title = "Short title") => Array.from({ length: count }, (_, id) => ({ id, title }));
const TALL_SCREEN_AND_ONE_SCROLL = 2800;

test("the finished cards cover a tall screen and one scroll before the board wakes up", () => {
  for (const title of ["Short title", "A long title that wraps over several lines ".repeat(4)]) {
    const tasks = cards(500, title);
    const count = firstPaintCardCount(tasks, 0, layout(false));
    const height = tasks.slice(0, count).reduce((sum, task) => sum + fittedTaskCardHeight(task, layout(false)) + 16, 0);
    assert.ok(height >= TALL_SCREEN_AND_ONE_SCROLL, `${count} cards cover ${height}px`);
  }
});

test("a very long column keeps the light version for cards far below the screen", () => {
  assert.ok(firstPaintCardCount(cards(500), 0, layout(false)) < 60);
});

test("a short column draws every card finished", () => {
  assert.equal(firstPaintCardCount(cards(3), 0, layout(false)), 3);
  assert.equal(firstPaintCardCount([], 0, layout(false)), 0);
});

test("a phone draws finished cards only in the columns it can show first", () => {
  assert.ok(firstPaintCardCount(cards(50), 0, layout(true)) > 0);
  assert.ok(firstPaintCardCount(cards(50), 1, layout(true)) > 0);
  assert.equal(firstPaintCardCount(cards(50), 2, layout(true)), 0);
  assert.ok(firstPaintCardCount(cards(50), 5, layout(false)) > 0);
});

test("a chip clicked before the board is ready opens the ticket", () => {
  const Card = () => null;
  const preview = loadModule(
    "src/components/PageComponents/Kanban/KanbanTaskComponents/TaskCardPreview.tsx",
    { "./KanbanTaskCard": { default: Card }, "./BoardCardData": { useBoardCardData: () => undefined } },
  ).default;
  const task = { id: 7, projectId: 15, uniqueIndex: 1, title: "Ticket", assignees: [] };
  for (const chip of [
    "openDetail", "setShowAssignModal", "setShowEstimateModal", "setShowPriorityModal",
    "setShowCreateLabelModal", "toggleDueDate", "eHandler",
  ]) {
    const opened = [];
    const card = preview.type({ task, onOpen: (ticket) => opened.push(ticket), onReveal: () => {} });
    card.props[chip](true);
    assert.deepEqual(opened, [task], chip);
  }
});
