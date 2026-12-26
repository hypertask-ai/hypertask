const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

function renderButton(props) {
  const Button = loadModule("src/components/Global/MobileFloatingActionButton.tsx", {
    "next/navigation": { usePathname: () => "/project" },
  }).default;
  return renderToStaticMarkup(
    React.createElement(Button, { ariaLabel: "Ask AI", icon: null, onClick: () => {}, ...props }),
  );
}

test("floating phone buttons react to a press", () => {
  const html = renderButton({});
  assert.match(html, /motion-safe:active:scale-95/);
  assert.match(html, /active:opacity-70/);
  assert.match(html, /transition-\[scale,opacity,background-color\]/);
});

test("pressing a stacked button keeps its place above the primary button", () => {
  const html = renderButton({ stackOffset: 60 });
  assert.match(html, /transform:translateY\(-60px\)/);
  assert.doesNotMatch(html, /transition-\[[^\]]*transform/);
});
