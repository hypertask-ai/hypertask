const assert = require("node:assert/strict");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loader, React } = require("./helpers/htpr-7260-ui.cjs");

const componentPath = "src/components/PageComponents/Kanban/KanbanTaskComponents/TaskDraggableContainer.tsx";
const overflowFlag = loader()("src/lib/flags/definitions/htpr-8927-board-card-overflow.ts");
const MobileViewContext = React.createContext(false);
const noop = () => {};
const cn = loader({
  "@/lib/constants/APIRouteConstants": {},
  "@/lib/realtime/client": {},
  "../api/global": {},
})("src/utils/undoActions/helperFuncs.ts").cn;

function render(mobile, props = {}) {
  const Component = loader({
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/flags/keys": {},
    "@/lib/flags/definitions/htpr-8927-board-card-overflow": overflowFlag,
    "@/lib/contexts/mobileContext": { MobileViewContext },
    "@/utils/undoActions/helperFuncs": { cn },
    "next/link": { default: ({ prefetch, ...rest }) => React.createElement("a", rest) },
  })(componentPath).default;
  return renderToStaticMarkup(React.createElement(MobileViewContext.Provider, { value: mobile },
    React.createElement(Component, {
      active: false, taskHref: "/detail/project-15/8255", openDetail: noop,
      ...props,
    }, "Task title")));
}

function parts(mobile, props) {
  const dom = new JSDOM(render(mobile, props));
  try {
    const card = dom.window.document.body.firstElementChild;
    return { card: [...card.classList], link: [...card.querySelector("a").classList] };
  } finally {
    dom.window.close();
  }
}

for (const mobile of [false, true]) {
  test(`${mobile ? "phone" : "desktop"} plain cards drop the hidden stroke and keep content 12px in`, () => {
    const on = parts(mobile, {});
    assert.ok(on.card.includes("rounded-[5px]"), "the card keeps the canonical radius");
    assert.ok(!on.card.includes("border-transparent"));
    assert.ok(on.card.includes("border-l-0"));
    assert.ok(on.card.includes(mobile ? "shadow-sm" : "shadow-md"));
    assert.ok(!on.card.includes("hover:shadow-md"), "hover never raises a second shadow");
    assert.deepEqual(on.link.sort(), ["flex", "flex-wrap", "gap-1.5", "items-center", "pl-3", "pr-2", "py-2"].sort());
  });

  test(`${mobile ? "phone" : "desktop"} active and blocked cards paint one bar on the card edge and keep 12px padding`, () => {
    for (const [props, bar, color] of [
      [{ active: true }, "before:border-l-2", "before:border-selected-item-border"],
      [{ blocked: true }, "before:border-l-4", "before:border-[hsl(0_62.8%_30.6%)]"],
      [{ active: true, blocked: true }, "before:border-l-4", "before:border-[hsl(0_62.8%_30.6%)]"],
    ]) {
      const on = parts(mobile, props);
      assert.ok(on.card.includes("border-l-0"), `${JSON.stringify(props)} never shifts the card content`);
      assert.ok(!on.card.includes("hover:shadow-md"), "a stroked card keeps one shadow");
      assert.ok(on.card.includes(bar), `${JSON.stringify(props)} paints its bar on the card edge`);
      assert.ok(on.card.includes(color), `${JSON.stringify(props)} keeps its bar colour`);
      assert.ok(!on.card.includes("border-l-4"), "no layout border stripe remains");
      assert.ok(!on.card.includes("border-l-[3px]"), "the blocked stripe is no longer 3px");
      assert.ok(on.link.includes("pl-3"), "the content keeps its 12px inset");
      assert.ok(!on.link.includes("p-2"));
    }
  });
}
