const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

global.React = React;
let viewport = {
  bottomInset: 0,
  layoutHeight: 800,
  visibleHeight: 800,
};

const Passthrough = ({ children }) => React.createElement("div", null, children);
const { MobileBottomSheet } = loadModule("src/components/Modals/Sheets/MobileBottomSheet.tsx", {
  "@/hooks/General/useMobileVisualViewport": { useMobileVisualViewport: () => viewport },
  "./AppSheet": { AppSheet: Passthrough, SheetScroller: Passthrough },
});

const renderSheet = (bottomSafeAreaFloor) =>
  renderToStaticMarkup(
    React.createElement(
      MobileBottomSheet,
      {
        bottomSafeAreaFloor,
        bottomSlot: React.createElement("span", null, "selector"),
        fullHeight: true,
        isOpen: true,
        keyboardAware: true,
        onClose: () => {},
      },
      React.createElement("span", null, "options"),
    ),
  );

test("the flagged reminder sheet clears Android bottom controls", () => {
  assert.match(
    renderSheet(true),
    /padding-bottom:max\(0\.75rem, env\(safe-area-inset-bottom\)\)/,
  );
  assert.match(renderSheet(false), /padding-bottom:0/);
});

test("an open keyboard removes the extra bottom clearance", () => {
  viewport = {
    bottomInset: 280,
    layoutHeight: 800,
    visibleHeight: 420,
  };
  assert.match(renderSheet(true), /padding-bottom:0/);
});
