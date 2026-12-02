const assert = require("node:assert/strict");
const fs = require("node:fs");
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

test("the side box property labels use the 4px corner token", () => {
  const source = fs.readFileSync(
    path.join(root, "src/components/PageComponents/TaskDetail/MainPageComponents/index.tsx"),
    "utf8",
  );
  assert.doesNotMatch(source, /rounded-\[5px\]/);
  const baseline = require("../eslint-local-rules/radius-baseline.json");
  assert.equal(baseline["src/components/PageComponents/TaskDetail/MainPageComponents/index.tsx"], undefined);
});
