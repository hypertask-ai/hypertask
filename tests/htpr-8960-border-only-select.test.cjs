const assert = require("node:assert/strict");
const test = require("node:test");
const { clsx } = require("clsx");
const { twMerge } = require("tailwind-merge");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

const MobileViewContext = React.createContext(false);
const empty = () => null;
const redStripe = "border-[hsl(0_62.8%_30.6%)]";

function loadCard() {
  return loader({
    "@/hooks/useFlag": { useFlag: () => false },
    "@/hooks/General/useCardParts": { useCardParts: () => loader()("src/lib/kanban/cardParts.ts").ALL_CARD_PARTS },
    "@/lib/contexts/mobileContext": { MobileViewContext },
    "@/lib/state": { useRecoilState: () => [null, empty] },
    "@/store": {},
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getActiveStalenessFromProject: () => false },
    "@/utils/undoActions/helperFuncs": { cn: (...args) => twMerge(clsx(args)) },
    "next/link": { default: ({ prefetch, ...props }) => React.createElement("a", props) },
    "./CardSubTasks": { default: empty },
    "./TaskTagsRow": { default: empty },
    "./TaskTopRow": { default: empty },
  })("src/components/PageComponents/Kanban/KanbanTaskComponents/KanbanTaskCard.tsx").default;
}

function harness(extra = {}, task = {}) {
  const Card = loadCard();
  const app = mount();
  const calls = { opened: 0, selected: [] };
  let defaultPrevented = null;
  const record = event => {
    defaultPrevented = event.defaultPrevented;
    event.preventDefault();
  };
  app.container.addEventListener("click", record);
  const props = {
    task: { id: 42, projectId: 15, uniqueIndex: 42, ticketNumber: "HTPR-42", title: "Example card", ...task },
    currentSetting: "Flattened", assignedUsers: [], agentAssignees: [], active: false,
    hover: false, hasDraft: false,
    openDetail: () => calls.opened++,
    onSelectionClick: (id, event) => calls.selected.push([id, Boolean(event?.shiftKey)]),
    provided: {
      innerRef: () => {},
      draggableProps: { "data-rfd-draggable-id": "task-42" },
      dragHandleProps: { "data-rfd-drag-handle-id": "handle-42" },
    },
    ...extra,
  };
  return {
    calls,
    render: state => app.render(React.createElement(Card, { ...props, ...state })),
    get container() { return app.container; },
    get link() { return app.container.querySelector("a[href='/detail/project-15/42']"); },
    get card() { return app.container.querySelector(".kanban-task-card"); },
    get defaultPrevented() { return defaultPrevented; },
    click(init = {}, target = this.link) {
      defaultPrevented = null;
      React.act(() => target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init })));
    },
    close() {
      app.container.removeEventListener("click", record);
      app.close();
    },
  };
}

test("no checkbox at rest, on hover, selected or while selecting, and card content never shifts", () => {
  const h = harness();
  try {
    const classNames = [];
    for (const state of [{}, { hover: true }, { selected: true, selectionMode: true }, { selectionMode: true }]) {
      h.render(state);
      assert.equal(h.container.querySelector("button[aria-label$='item']"), null);
      assert.doesNotMatch(h.link.className, /pl-7/);
      classNames.push(h.link.className);
    }
    assert.equal(new Set(classNames).size, 1, "link classes identical in every state");
  } finally {
    h.close();
  }
});

for (const blocked of [false, true]) {
  test(`selected card is outlined in hypertasks-purple${blocked ? " and keeps the blocked red stripe" : ""}`, () => {
    const h = harness({}, blocked ? { blockingTasks: [{ id: 1 }] } : {});
    try {
      h.render({ selected: true, selectionMode: true });
      const classes = [...h.card.classList];
      assert.ok(classes.includes("!outline-hypertasks-purple"));
      assert.ok(classes.includes("bg-kanban-active-cardbg"));
      assert.equal(classes.includes(`before:${redStripe}`), blocked);
      assert.ok(!classes.some(name => name.startsWith("ring-")));
    } finally {
      h.close();
    }
  });
}

test("Shift+click selects, plain click opens, Cmd and Ctrl click toggle selection", () => {
  const h = harness();
  try {
    h.render({});
    h.click({ shiftKey: true });
    assert.deepEqual(h.calls.selected, [[42, true]]);
    assert.equal(h.calls.opened, 0);
    assert.equal(h.defaultPrevented, true, "shift click must not open a browser window");
    h.click({});
    assert.equal(h.calls.opened, 1);
    assert.deepEqual(h.calls.selected, [[42, true]]);
    for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { ctrlKey: true, shiftKey: true }, { metaKey: true, shiftKey: true }]) {
      h.click(modifier);
      assert.equal(h.defaultPrevented, true, `${JSON.stringify(modifier)} selects instead of opening a new tab`);
    }
    assert.equal(h.calls.opened, 1);
    assert.deepEqual(h.calls.selected, [[42, true], [42, false], [42, false], [42, true], [42, true]]);
  } finally {
    h.close();
  }
});

test("while cards are selected a plain click toggles instead of opening", () => {
  const h = harness();
  try {
    h.render({ selectionMode: true });
    h.click({});
    assert.deepEqual(h.calls.selected, [[42, false]]);
    assert.equal(h.calls.opened, 0);
    h.click({}, h.card);
    assert.deepEqual(h.calls.selected, [[42, false], [42, false]]);
    assert.equal(h.calls.opened, 0);
    h.click({ ctrlKey: true });
    assert.equal(h.defaultPrevented, true);
    assert.equal(h.calls.selected.length, 3);
  } finally {
    h.close();
  }
});

test("archived cards without a selection handler still open on click", () => {
  const h = harness({ onSelectionClick: undefined });
  try {
    h.render({ selectionMode: true });
    h.click({ shiftKey: true });
    h.click({});
    assert.equal(h.calls.opened, 1);
  } finally {
    h.close();
  }
});

test("drag handles and draggable props stay on the card", () => {
  const h = harness();
  try {
    h.render({});
    assert.deepEqual(
      { id: h.card.getAttribute("data-rfd-draggable-id"), handle: h.card.getAttribute("data-rfd-drag-handle-id") },
      { id: "task-42", handle: "handle-42" },
    );
  } finally {
    h.close();
  }
});

const layoutKeys = ["border-l-0", "border-l-4", "border-l-[3px]", "p-2", "pl-3", "py-2", "pr-2"];
const layoutOf = (h) => [...h.card.classList, ...h.link.classList].filter(name => layoutKeys.includes(name)).sort().join(" ");

for (const blocked of [false, true]) {
  for (const active of [false, true]) {
    test(`${blocked ? "blocked" : "plain"}, ${active ? "active" : "idle"}: selecting never changes card padding or border width`, () => {
      const h = harness({ active }, blocked ? { blockingTasks: [{ id: 1 }] } : {});
      try {
        h.render({});
        const before = layoutOf(h);
        h.render({ selected: true, selectionMode: true });
        assert.equal(layoutOf(h), before);
        h.render({ selectionMode: true });
        assert.equal(layoutOf(h), before);
      } finally {
        h.close();
      }
    });
  }
}
