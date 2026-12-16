const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { act } = React;
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const stubs = {
  react: React,
  "react/jsx-runtime": require("react/jsx-runtime"),
  "react-dom": require("react-dom"),
  "react-dom/client": require("react-dom/client"),
  "@/hooks/Inbox/useInboxZeroStyling": {
    useInboxZeroStyling: () => ({ classes: { textPrimary: "text-primary", textSecondary: "text-secondary" } }),
  },
  "lucide-react": { Circle: () => null },
};

function renderSplitTitle() {
  const SplitTitle = loadModule("src/components/notifications/inboxSplit/SplitTitle.tsx", stubs).default;
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: "https://app.hypertask.ai/inbox",
  });
  const previous = {
    window: global.window,
    document: global.document,
    actEnvironment: global.IS_REACT_ACT_ENVIRONMENT,
  };
  global.window = dom.window;
  global.document = dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(dom.window.document.getElementById("root"));
  act(() =>
    root.render(
      React.createElement(SplitTitle, {
        tab: { idx: 0, project: "Inbox", length: 2, hasUnseen: false },
        isSelected: false,
        onClick: () => {},
      }),
    ),
  );
  const button = dom.window.document.querySelector("button");
  try {
    assert.ok(button, "SplitTitle renders a button");
    return [...button.classList];
  } finally {
    act(() => root.unmount());
    dom.window.close();
    global.window = previous.window;
    global.document = previous.document;
    global.IS_REACT_ACT_ENVIRONMENT = previous.actEnvironment;
  }
}

test("inbox split tab keeps horizontal tab spacing without the Bootstrap p-0 override", () => {
  const tokens = renderSplitTitle();
  assert.ok(tokens.includes("@md:pr-[10px]"), "desktop tab keeps @md:pr-[10px]");
  assert.ok(tokens.includes("@lg:pr-[15px]"), "desktop tab keeps @lg:pr-[15px]");
  assert.equal(
    tokens.includes("p-0"),
    false,
    "p-0 is absent because legacy Bootstrap .p-0 { padding: 0 !important } overrides tab padding",
  );
});
