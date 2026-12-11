const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const hydration = { useHydrated: () => false };
const mobile = loadModule("src/lib/contexts/mobileContext.tsx", { "@/hooks/General/useHydrated": hydration });
const undo = loadModule("src/hooks/General/useUndo.tsx", {
  "@/utils/undoActions": { __esModule: true, default: {} },
  "@/components/undoToast": {
    MOBILE_UNDO_ACTION_WINDOW_MS: 7_500,
    UNDO_ACTION_WINDOW_MS: 15_000,
    UndoToaster: () => "undo-toast-id",
  },
  "react-hot-toast": { __esModule: true, default: { dismiss() {} }, toast: () => {} },
  "@/lib/errors/userError": { notifyError() {} },
  "@/lib/contexts/mobileContext": mobile,
});
const ShareLayout = loadModule("src/app/share/layout.tsx", { "@/hooks/General/useUndo": undo }).default;

let context;
function SharedTicketStarAndPinConsumer() {
  context = undo.useUndoContext();
  return React.createElement("output", null, String(context.undoData.length));
}

test("a share link renders the shared ticket components that read the undo context", async () => {
  const markup = renderToStaticMarkup(React.createElement(ShareLayout, null, React.createElement(SharedTicketStarAndPinConsumer)));
  assert.equal(markup, "<output>0</output>");
  assert.equal(await context.undoLatest(), false);
  assert.doesNotThrow(() => context.performActionAndStoreUndoData({ taskId: 1 }, "Undo", () => {}));
  assert.equal(context.undoAction("UNDO_STAR", {}), undefined);
});

test("the provider still owns the context on pages that mount it", () => {
  renderToStaticMarkup(React.createElement(SharedTicketStarAndPinConsumer));
  const fallbackStore = context.performActionAndStoreUndoData;
  renderToStaticMarkup(React.createElement(undo.UndoProvider, null, React.createElement(SharedTicketStarAndPinConsumer)));
  assert.notEqual(context.performActionAndStoreUndoData, fallbackStore);
  assert.deepEqual(context.undoData, []);
});
