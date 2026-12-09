const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const postcss = require("postcss");
const { compile } = require("@tailwindcss/node");
const { loader, React, root } = require("./helpers/htpr-7260-ui.cjs");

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
    "@/hooks/useFlag": {
      useFlag: () => false,
    },
    "@/lib/flags/definitions/htpr-8927-board-card-overflow": overflowFlag,
    "@/lib/contexts/mobileContext": { MobileViewContext },
    "@/utils/undoActions/helperFuncs": { cn },
    "next/link": { default: ({ prefetch, ...rest }) => React.createElement("a", rest) },
  })(componentPath).default;
  return renderToStaticMarkup(React.createElement(MobileViewContext.Provider, { value: mobile },
    React.createElement(Component, {
      active: false, taskHref: "/detail/project-15/7614", openDetail: noop,
      selectionControl: React.createElement("button", { "aria-label": "Select card" }),
      ...props,
    }, "Task title")));
}

function classes(mobile, props) {
  const dom = new JSDOM(render(mobile, props));
  try {
    return [...dom.window.document.body.firstElementChild.classList];
  } finally {
    dom.window.close();
  }
}

for (const mobile of [false, true]) {
  test(`${mobile ? "phone" : "desktop"} selected cards outline instead of ringing, and keep their layout and contents`, () => {
    for (const blocked of [false, true]) {
      for (const active of [false, true]) {
        const props = { selected: true, blocked, active };
        const selected = classes(mobile, props);
        assert.ok(!selected.some(name => name.startsWith("ring-")), "no inset selection shadow remains");
        for (const name of ["!outline-solid", "!outline-1", "!-outline-offset-1", "!outline-hypertasks-purple", "bg-kanban-active-cardbg", "rounded-[5px]", "kanban-task-card"]) {
          assert.ok(selected.includes(name), name);
        }
        assert.ok(selected.includes("border-l-0"), "the bar paints on the card edge instead of shifting content");
        assert.equal(selected.includes("before:border-l-4"), blocked, "only a blocked card paints the red bar on top");
        assert.equal(render(mobile, props).replace(/class="[^"]*"/g, ""),
          render(mobile, { selected: false, blocked, active }).replace(/class="[^"]*"/g, ""));
      }
    }
  });

  test(`${mobile ? "phone" : "desktop"} unselected cards carry no selection outline`, () => {
    for (const blocked of [false, true]) {
      for (const active of [false, true]) {
        const rest = classes(mobile, { selected: false, blocked, active });
        assert.ok(!rest.some(name => /^(?:!?outline-(?:solid|1)$|!-outline-offset-)/.test(name)));
        assert.ok(!rest.some(name => name.startsWith("ring-")));
      }
    }
  });
}

test("selection compiles to an important one-pixel border-box outline, independent of theme shadows and radius", async () => {
  const added = classes(true, { selected: true, blocked: true }).filter(name => /^(?:!outline(?:-|$)|!-outline-offset-)/.test(name));
  const compiler = await compile('@import "./src/styles/tailwind-entry.css";', { base: root, onDependency: noop });
  const css = postcss.parse(compiler.build(added));
  const declarations = new Map();
  css.walkDecls(decl => {
    const selector = decl.parent.selector?.replace(/\\(.)/g, "$1");
    if (!added.some(name => selector === `.${name}`)) return;
    assert.ok(decl.important, `${decl.prop} must beat unlayered theme rules`);
    declarations.set(decl.prop, decl.value);
    for (let parent = decl.parent; parent; parent = parent.parent) {
      assert.ok(parent.type !== "atrule" || parent.name !== "media", "selection must work at every viewport width");
    }
  });
  assert.equal(declarations.get("--tw-outline-style"), "solid", "outline-none cannot reset the selected style");
  assert.match(declarations.get("outline-style"), /^(?:solid|var\(--tw-outline-style\))$/);
  assert.equal(declarations.get("outline-width"), "1px");
  assert.match(declarations.get("outline-offset"), /^(?:-1px|calc\(1px \* -1\)|calc\(-1px\))$/, "the line sits on the card's own outer edge");
  const outlineColor = declarations.get("outline-color");
  if (outlineColor === "var(--color-hypertasks-purple)") {
    let themeColor;
    css.walkDecls("--color-hypertasks-purple", decl => { themeColor = decl.value; });
    assert.equal(themeColor.toLowerCase(), "#4455bb");
  } else {
    assert.equal(outlineColor.toLowerCase(), "#4455bb");
  }
  for (const name of added) {
    assert.ok(!/rounded|border-l-(?:\d|\[\d)|[wh]-|p[trblxy]?-/.test(name), "no selection layout or radius change");
  }
  const bootstrap = postcss.parse(fs.readFileSync(require.resolve("bootstrap/dist/css/bootstrap.css"), "utf8"));
  const shadowSm = [];
  bootstrap.walkDecls("box-shadow", decl => {
    if (decl.parent.selector === ".shadow-sm") shadowSm.push(decl);
  });
  assert.equal(shadowSm.length, 1, "phone shadows replace ring box-shadows, but cannot replace an outline");
  assert.ok(shadowSm[0].important);
  for (const theme of ["porcelain", "graphite", "amoled", "dia", "rounded"]) {
    const sheet = postcss.parse(fs.readFileSync(path.join(root, `src/styles/tailwindThemes/${theme}.css`), "utf8"));
    sheet.walkDecls(/^outline(?:-|$)/, decl => {
      if (decl.parent.selector?.includes(".kanban-task-card")) {
        assert.equal(Boolean(decl.important), false, `${theme} must not override the selected outline`);
      }
    });
  }
  const cardStyle = theme => {
    const sheet = postcss.parse(fs.readFileSync(path.join(root, `src/styles/tailwindThemes/${theme}.css`), "utf8"));
    const rules = [];
    sheet.walkRules(/\.kanban-task-card$/, rule => rules.push(rule));
    assert.equal(rules.length, 1, `${theme} must style the kanban card once`);
    const declarations = new Map(rules[0].nodes.map(node => [node.prop, node.value]));
    let cardWideShadowNone = false;
    sheet.walkDecls("box-shadow", decl => {
      const selector = decl.parent.selector ?? "";
      if (selector.split(",").some(part => part.trim().endsWith("*")) && decl.value === "none") cardWideShadowNone = true;
    });
    return { radius: declarations.get("border-radius"), shadow: declarations.get("box-shadow"), cardWideShadowNone };
  };
  const rounded = cardStyle("rounded");
  assert.equal(rounded.radius, "var(--m3-m)");
  assert.equal(rounded.shadow ?? (rounded.cardWideShadowNone ? "none" : undefined), "none",
    "the rounded theme leaves the card without a shadow");
  const dia = cardStyle("dia");
  assert.equal(dia.radius, "10px");
  assert.ok(dia.shadow && dia.shadow !== "none", "the dia theme keeps its own card shadow");
});

