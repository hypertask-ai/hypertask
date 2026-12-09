const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const { sortViewsByOrder } = loadModule("src/utils/helperFunctions/Views/ViewOrderHelperFunctions.ts");
const { BUILTIN_VIEW_IDS, BUILTIN_VIEWS } = loadModule("src/lib/constants/builtinViews.ts");

const savedView = (id, createdAt) => ({ id, title: id, createdAt });
const ids = (views) => views.map((view) => view.id);

test("built-in views default to the end of the bar, in declaration order", () => {
  const views = [
    ...BUILTIN_VIEWS,
    savedView("default", "2024-01-01"),
    savedView("saved-b", "2024-03-01"),
    savedView("saved-a", "2024-02-01"),
  ];

  assert.deepEqual(ids(sortViewsByOrder(views, undefined, "default")), [
    "default",
    BUILTIN_VIEW_IDS.decisions,
    "saved-a",
    "saved-b",
    ...BUILTIN_VIEWS.map((view) => view.id).filter((id) => id !== BUILTIN_VIEW_IDS.decisions),
  ]);
});

test("a dragged built-in keeps its new position ahead of saved views", () => {
  const views = [
    ...BUILTIN_VIEWS,
    savedView("default", "2024-01-01"),
    savedView("saved-a", "2024-02-01"),
    savedView("saved-b", "2024-03-01"),
  ];
  const order = [
    "default",
    BUILTIN_VIEW_IDS.overdue,
    "saved-a",
    "saved-b",
    BUILTIN_VIEW_IDS.myTasks,
    BUILTIN_VIEW_IDS.blocked,
    BUILTIN_VIEW_IDS.blockedByMe,
    BUILTIN_VIEW_IDS.agents,
    BUILTIN_VIEW_IDS.currentCycle,
    BUILTIN_VIEW_IDS.nextCycle,
    BUILTIN_VIEW_IDS.decisions,
  ];

  assert.deepEqual(ids(sortViewsByOrder(views, order, "default")), order);
});

test("the default view stays first even if the order says otherwise", () => {
  const views = [savedView("default", "2024-01-01"), savedView("saved-a", "2024-02-01")];
  assert.equal(
    ids(sortViewsByOrder(views, ["saved-a", "default"], "default"))[0],
    "default",
  );
});
