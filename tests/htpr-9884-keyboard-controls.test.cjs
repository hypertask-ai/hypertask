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
  "@/hooks/useFlag": { useFlag: () => false },
  "@/hooks/Inbox/useInboxZeroStyling": {
    useInboxZeroStyling: () => ({ classes: { textPrimary: "text-primary", textSecondary: "text-secondary" } }),
  },
  "@/lib/flags/definitions/htpr-9830-tabular-chrome-stability": {
    HTPR_9830_TABULAR_CHROME_STABILITY_FLAG: "htpr-9830-tabular-chrome-stability",
  },
  "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
  "@/components/Common/Tooltip": { default: () => null },
  "@/components/Common/UserAvatar": { default: () => null },
  "@/components/Common/PersonHovercard": { default: () => null, ParentPersonHovercard: () => null },
  "@/utils/undoActions/helperFuncs": {
    cn: (...values) => values.flat(Infinity).filter(Boolean).join(" "),
  },
  "lucide-react": { Circle: () => null, Search: () => null, Plus: () => null },
};

function withScreen(element, run) {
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
  act(() => root.render(element));
  const screen = {
    document: dom.window.document,
    click(node) {
      act(() => node.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })));
    },
  };
  try {
    run(screen);
  } finally {
    act(() => root.unmount());
    dom.window.close();
    global.window = previous.window;
    global.document = previous.document;
    global.IS_REACT_ACT_ENVIRONMENT = previous.actEnvironment;
  }
}

const nativeButton = (document, text) => {
  const node = [...document.querySelectorAll("button")].find((button) =>
    button.textContent.includes(text),
  );
  assert.ok(node, `${text} is a native button`);
  return node;
};

const loadSplitTitle = () =>
  loadModule("src/components/notifications/inboxSplit/SplitTitle.tsx", stubs).default;
const loadTaskDetail = () =>
  loadModule("src/components/PageComponents/TaskDetail/MainPageComponents/index.tsx", stubs);
const splitTab = (overrides) =>
  React.createElement(loadSplitTitle(), {
    tab: { idx: 0, project: "Inbox", length: 2, hasUnseen: false },
    isSelected: false,
    onClick: () => {},
    ...overrides,
  });

test("inbox split tabs are native buttons that expose and run their active state", () => {
  const clicks = [];
  for (const isSelected of [true, false]) {
    withScreen(splitTab({ isSelected, onClick: () => clicks.push(String(isSelected)) }), (screen) => {
      const tab = nativeButton(screen.document, "Inbox");
      assert.equal(tab.getAttribute("type"), "button");
      assert.equal(tab.getAttribute("aria-pressed"), String(isSelected));
      screen.click(tab);
    });
  }
  assert.deepEqual(clicks, ["true", "false"]);
});

test("the unread dot carries screen-reader text and a read split does not", () => {
  withScreen(splitTab({ tab: { idx: 0, project: "Inbox", length: 2, hasUnseen: false } }), (screen) => {
    const label = [...nativeButton(screen.document, "Inbox").querySelectorAll("span")].find(
      (span) => span.className === "sr-only" && span.textContent === "Unread",
    );
    assert.ok(label, "the unread dot is named for screen readers");
  });
  withScreen(splitTab({ tab: { idx: 0, project: "Inbox", length: 2, hasUnseen: true } }), (screen) => {
    assert.equal(screen.document.body.textContent.includes("Unread"), false);
  });
});

test("kanban header icons are native buttons with an accessible name", () => {
  const HeaderIconWrapper = loadModule(
    "src/components/PageComponents/Kanban/HeaderComponents/HeaderIconWrapper.tsx",
    stubs,
  ).default;
  const clicks = [];
  withScreen(
    React.createElement(
      HeaderIconWrapper,
      { label: "Show filter options", onClick: () => clicks.push("filter") },
      React.createElement("span", null, "icon"),
    ),
    (screen) => {
      const control = screen.document.querySelector("button");
      assert.ok(control, "the header icon is a native button");
      assert.equal(control.getAttribute("type"), "button");
      assert.equal(control.getAttribute("aria-label"), "Show filter options");
      screen.click(control);
    },
  );
  assert.deepEqual(clicks, ["filter"]);
});

test("ticket property rows are native buttons that run their action", () => {
  const { LocalRightSideInfo } = loadTaskDetail();
  const clicks = [];
  withScreen(
    React.createElement(LocalRightSideInfo, {
      title: "Status",
      onClick: () => clicks.push("status"),
      left: 0,
      bottom: -40,
      tooltipText: "Change Status",
      KeyCombination: ["M"],
    }),
    (screen) => {
      const row = nativeButton(screen.document, "Status");
      assert.equal(row.getAttribute("type"), "button");
      screen.click(row);
    },
  );
  assert.deepEqual(clicks, ["status"]);
});

test("a ticket property label with no action stays out of the tab order", () => {
  const { TaskInfoLabel } = loadTaskDetail();
  withScreen(React.createElement(TaskInfoLabel, null, "Followers"), (screen) => {
    assert.equal(screen.document.querySelector("button"), null);
    assert.equal(screen.document.body.textContent, "Followers");
  });
});
