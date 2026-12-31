const assert = require("node:assert/strict");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const postcss = require("postcss");
const { compile } = require("@tailwindcss/node");
const { loader, React, root } = require("./helpers/htpr-7260-ui.cjs");

const componentPath = "src/components/PageComponents/Kanban/KanbanTaskComponents/TaskDraggableContainer.tsx";
const kanbanCardLinkClassName = "px-3 py-2 gap-2";
const MobileViewContext = React.createContext(false);
const noop = () => {};
const cn = loader({
  "@/lib/constants/APIRouteConstants": {},
  "@/lib/realtime/client": {},
  "../api/global": {},
})("src/utils/undoActions/helperFuncs.ts").cn;

function render(mobile, props) {
  const Component = loader({
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/contexts/mobileContext": { MobileViewContext },
    "@/utils/undoActions/helperFuncs": { cn },
    "next/link": { default: ({ prefetch, ...rest }) => React.createElement("a", rest) },
  })(componentPath).default;
  return renderToStaticMarkup(React.createElement(MobileViewContext.Provider, { value: mobile },
    React.createElement(Component, {
      active: false, taskHref: "/detail/project-15/9070", openDetail: noop,
      linkClassName: kanbanCardLinkClassName,
      ...props,
    }, "Task title")));
}

function parts(mobile, props = {}) {
  const dom = new JSDOM(render(mobile, props));
  try {
    const card = dom.window.document.body.firstElementChild;
    return { card: [...card.classList], link: [...card.querySelector("a").classList] };
  } finally {
    dom.window.close();
  }
}

const boxClass = /^-?(?:border(?:-[xytrblse])?(?:-\d+|-\[\d[^\]]*\])?|p[xytrblse]?-\S+)$/;

function geometry(mobile, props) {
  const { card, link } = parts(mobile, props);
  return {
    card: card.filter(name => boxClass.test(name)).sort(),
    link: link.filter(name => boxClass.test(name)).sort(),
  };
}

const states = [];
for (const blocked of [false, true]) {
  for (const selected of [false, true]) {
    for (const onSelectToggle of [undefined, noop]) {
      states.push({ blocked, selected, onSelectToggle });
    }
  }
}

for (const mobile of [false, true]) {
  test(`${mobile ? "phone" : "desktop"} moving keyboard focus onto or off a card never changes its borders or padding`, () => {
    const still = geometry(mobile, { active: false });
    for (const state of states) {
      for (const active of [false, true]) {
        assert.deepEqual(geometry(mobile, { ...state, active }), still,
          `${JSON.stringify({ ...state, onSelectToggle: Boolean(state.onSelectToggle), active })} must keep the card's text in place`);
      }
    }
    assert.ok(still.card.includes("border-l-0"));
  });

  test(`${mobile ? "phone" : "desktop"} the focused card shows a wide, high-contrast bar drawn over its edge, blocked or not`, () => {
    const focused = parts(mobile, { active: true }).card;
    for (const blocked of [false, true]) {
      const { card } = parts(mobile, { active: true, blocked });
      for (const name of [
        "before:pointer-events-none", "before:absolute", "before:inset-0", "before:rounded-[inherit]",
        "before:border-l-4", "before:border-white-black",
      ]) {
        assert.ok(card.includes(name), `focused card needs ${name} when blocked is ${blocked}`);
      }
      assert.ok(!card.includes("before:border-[hsl(0_62.8%_30.6%)]"), "focus wins the bar over the blocked color");
    }
    assert.ok(focused.includes("border-white-black"), "the rounded theme still finds the focused card");
    assert.ok(!parts(mobile, { active: false }).card.some(name => name.startsWith("before:")), "idle cards draw no bar");
    for (const state of [{ active: false }, { active: false, selected: true }, { active: true, selected: true }]) {
      const blocked = parts(mobile, { ...state, blocked: true }).card;
      assert.ok(blocked.includes("before:border-l-4"));
      assert.ok(blocked.includes("before:border-[hsl(0_62.8%_30.6%)]"));
      assert.ok(blocked.includes("before:absolute"));
    }
  });
}

test("the focus bar compiles to a click-through overlay on the card's ::before", async () => {
  const added = parts(false, { active: true }).card.filter(name => name.startsWith("before:"));
  const compiler = await compile('@import "./src/styles/tailwind-entry.css";', { base: root, onDependency: noop });
  const css = postcss.parse(compiler.build(added));
  const declarations = new Map();
  css.walkDecls(decl => {
    const selectors = [];
    for (let node = decl.parent; node && node.type !== "root"; node = node.parent) {
      if (node.selector) selectors.unshift(node.selector);
    }
    const selector = selectors.join(" ").replace(/\\(.)/g, "$1");
    if (!selector.includes("::before") || !added.some(name => selector.includes(`.${name}`))) return;
    declarations.set(decl.prop, decl.value);
  });
  assert.equal(declarations.get("position"), "absolute");
  assert.equal(declarations.get("pointer-events"), "none");
  assert.equal(declarations.get("border-left-width"), "4px");
  assert.equal(declarations.get("border-radius"), "inherit");
  assert.match(declarations.get("border-color"), /white-black/);
  assert.ok(!declarations.has("transition-property"), "the bar never animates");
});
