const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const postcss = require("postcss");
const { compile } = require("@tailwindcss/node");
const { loader, React, root } = require("./helpers/htpr-7260-ui.cjs");

const flagKey = "htpr-9070-still-focus-bar";
const componentPath = "src/components/PageComponents/Kanban/KanbanTaskComponents/TaskDraggableContainer.tsx";
const kanbanCardLinkClassName = "px-3 py-2 gap-2";
const flagPath = `src/lib/flags/definitions/${flagKey}.ts`;
const MobileViewContext = React.createContext(false);
const noop = () => {};
const cn = loader({
  "@/lib/constants/APIRouteConstants": {},
  "@/lib/realtime/client": {},
  "../api/global": {},
})("src/utils/undoActions/helperFuncs.ts").cn;

function render(enabled, mobile, props) {
  const Component = loader({
    "@/hooks/useFlag": { useFlag: key => key === flagKey && enabled },
    "@/lib/flags/keys": { HTPR_9070_STILL_FOCUS_BAR_FLAG: flagKey },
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

function parts(enabled, mobile, props = {}) {
  const dom = new JSDOM(render(enabled, mobile, props));
  try {
    const card = dom.window.document.body.firstElementChild;
    return { card: [...card.classList], link: [...card.querySelector("a").classList] };
  } finally {
    dom.window.close();
  }
}

const boxClass = /^-?(?:border(?:-[xytrblse])?(?:-\d+|-\[\d[^\]]*\])?|p[xytrblse]?-\S+)$/;

function geometry(enabled, mobile, props) {
  const { card, link } = parts(enabled, mobile, props);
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
    const still = geometry(true, mobile, { active: false });
    for (const state of states) {
      for (const active of [false, true]) {
        assert.deepEqual(geometry(true, mobile, { ...state, active }), still,
          `${JSON.stringify({ ...state, onSelectToggle: Boolean(state.onSelectToggle), active })} must keep the card's text in place`);
      }
    }
    assert.ok(still.card.includes("border-l-0"));
  });

  test(`${mobile ? "phone" : "desktop"} the focused card still shows a thin bar drawn over its edge`, () => {
    const focused = parts(true, mobile, { active: true }).card;
    for (const name of [
      "before:pointer-events-none", "before:absolute", "before:inset-0", "before:rounded-[inherit]",
      "before:border-l-2", "before:border-selected-item-border",
    ]) {
      assert.ok(focused.includes(name), `focused card needs ${name}`);
    }
    assert.ok(focused.includes("border-white-black"), "the rounded theme still finds the focused card");
    assert.ok(!parts(true, mobile, { active: false }).card.some(name => name.startsWith("before:")), "idle cards draw no bar");
    for (const active of [false, true]) {
      const blocked = parts(true, mobile, { active, blocked: true }).card;
      assert.ok(blocked.includes("before:border-l-4"));
      assert.ok(blocked.includes("before:border-[hsl(0_62.8%_30.6%)]"));
      assert.ok(blocked.includes("before:absolute"));
    }
  });

  test(`${mobile ? "phone" : "desktop"} flag off keeps the old 4px border that pushes focused card text right`, () => {
    assert.notDeepEqual(geometry(false, mobile, { active: true }), geometry(false, mobile, { active: false }));
    assert.ok(parts(false, mobile, { active: true }).card.includes("border-l-4"));
  });
}

test("the focus bar compiles to a click-through overlay on the card's ::before", async () => {
  const added = parts(true, false, { active: true }).card.filter(name => name.startsWith("before:"));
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
  assert.equal(declarations.get("border-left-width"), "2px");
  assert.equal(declarations.get("border-radius"), "inherit");
  assert.match(declarations.get("border-color"), /border-active|selected-item-border/);
  assert.ok(!declarations.has("transition-property"), "the bar never animates");
});

test("the discovered flag is a small default-Everyone bugfix", () => {
  assert.ok(fs.existsSync(path.join(root, flagPath)), "the ticket flag must be defined");
  const flag = loader()(flagPath);
  assert.equal(flag.HTPR_9070_STILL_FOCUS_BAR_FLAG, flagKey);
  assert.equal(flag.default.key, flagKey);
  assert.equal(flag.default.kind, "bugfix");
  assert.equal(flag.default.defaultMode, "EVERYONE");
  assert.equal(flag.default.releaseRisk.risk, "small");
  assert.ok(flag.default.releaseRisk.reason.trim());
});
