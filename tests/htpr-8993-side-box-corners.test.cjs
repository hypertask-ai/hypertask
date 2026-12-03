const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const sass = require("sass");

const root = path.resolve(__dirname, "..");
const css = sass.compile(path.join(root, "src/styles/globals.scss"), {
  loadPaths: [path.join(root, "src/styles"), path.join(root, "node_modules")],
  silenceDeprecations: ["import"],
  style: "expanded",
}).css;

const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
  selector: selector.trim(),
  body,
}));

test("the ticket side box outline keeps 4px corners in Light, AMOLED and Graphite 2", () => {
  const outlineRules = rules.filter(
    ({ selector }) =>
      selector.includes("data-task-box-outlines") &&
      selector.includes("[data-task-properties-rail]") &&
      !selector.includes(".dia"),
  );
  assert.ok(outlineRules.length > 0);
  for (const { body } of outlineRules) {
    assert.match(body, /border-radius:\s*4px\s*!important/);
  }
});

test("the side box property labels hold no radius baseline exception", () => {
  const baseline = require("../eslint-local-rules/radius-baseline.json");
  assert.equal(baseline["src/components/PageComponents/TaskDetail/MainPageComponents/index.tsx"], undefined);
});

test("Add field is a real button that a click or keyboard can reach", () => {
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const { loadModule } = require("./helpers/loadModule.cjs");
  const { QuietAddLink } = loadModule("src/components/PageComponents/TaskDetail/MainPageComponents/index.tsx", {
    "@/hooks/useFlag": { useFlag: () => false },
    "@/components/Common/Tooltip": { default: () => null },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/models/model": {},
    "./TaskInfoLabel": { TaskInfoLabel: () => null },
    "./TaskInfoColumnContainer": { TaskInfoColumnContainer: () => null },
    "./TaskInfoValue": { TaskInfoValue: () => null },
    "@/utils/undoActions/helperFuncs": { cn: (...values) => values.filter(Boolean).join(" ") },
    "@/components/Common/UserAvatar": { default: () => null },
    "@/components/Common/PersonHovercard": { ParentPersonHovercard: () => null },
  });
  const html = renderToStaticMarkup(React.createElement(QuietAddLink, { label: "Add field", onClick: () => {} }));
  assert.match(html, /^<button type="button"[^>]*>.*Add field<\/button>$/);
});
