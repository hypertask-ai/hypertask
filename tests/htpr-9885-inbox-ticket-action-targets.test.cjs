const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { act } = React;
const { createRoot } = require("react-dom/client");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");
const { createFixture } = require("./inbox-hover-layout.test.cjs");

const DESKTOP_TARGET = 24;
const PHONE_TARGET = 44;
const INBOX_ICON = 18;
const HEADER_ICON = 20;
const PHONE_ACTION_BOX = 32;
const CHECKBOX_BOX = 15;
const root = path.resolve(__dirname, "..");

const spacingPx = (value) =>
  value.startsWith("[") ? Number(value.slice(1, -2)) : Number(value) * 4;

const classNameOf = (element) => element.getAttribute("class") ?? "";

const axisMinimum = (element, axis) => {
  const match = classNameOf(element).match(
    new RegExp(`(?:^|\\s)min-${axis}-(\\[[^\\]]+\\]|[\\d.]+)`),
  );
  return match ? spacingPx(match[1]) : 0;
};

const negativeMargin = (element) => {
  const className = classNameOf(element);
  const arbitrary = className.match(/(?:^|\s)-m-\[([\d.]+)px\]/);
  if (arbitrary) return Number(arbitrary[1]);
  const step = className.match(/(?:^|\s)-m-([\d.]+)(?=\s|$)/);
  return step ? spacingPx(step[1]) : 0;
};

const beforeInset = (className) => {
  const match = className.match(/(?:^|\s)before:-inset-(\[[^\]]+\]|[\d.]+)/);
  assert.ok(match, `an invisible hit area is declared in ${className}`);
  return spacingPx(match[1]);
};

const svgHeight = (button) => {
  const svg = button.querySelector("svg");
  const styled = Number.parseFloat(svg.style.height);
  return styled || Number(svg.getAttribute("height"));
};

const desktopTarget = (button, icon) => {
  assert.ok(
    axisMinimum(button, "h") >= DESKTOP_TARGET,
    `height target ${axisMinimum(button, "h")}px for ${classNameOf(button)}`,
  );
  assert.ok(
    axisMinimum(button, "w") >= DESKTOP_TARGET,
    `width target ${axisMinimum(button, "w")}px for ${classNameOf(button)}`,
  );
  assert.equal(
    axisMinimum(button, "h") - 2 * negativeMargin(button),
    icon,
    "the invisible growth is cancelled so the painted row keeps its geometry",
  );
};

const buttonNamed = (scope, label) => {
  const button = scope.querySelector(`button[aria-label="${label}"]`);
  assert.ok(button, `a button named "${label}"`);
  return button;
};

const noop = () => {};
const box = ({ children }) => React.createElement("div", null, children);
const joinClasses = (...values) => values.filter(Boolean).join(" ");

const ticketStubs = {
  "@/components/Common/Tooltip": { default: () => null },
  "@/lib/constants": { __esModule: true, default: { gThenKeyDelay: 500 } },
  "@/lib/contexts/TaskDetail/TaskProvider": {
    useTaskContext: () => ({
      currentTask: { status: "Normal", _count: { notifications: 1 } },
      showRemindMeModal: false,
      setShowRemindMeModal: noop,
      isRecording: false,
    }),
  },
  "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
  "@/utils/helperFunctions/helperFunctions": { returnIfModalOrInputActive: () => false },
  "next/navigation": {
    useSearchParams: () => new URLSearchParams(),
    useRouter: () => ({ push: noop, replace: noop, refresh: noop }),
  },
};

const timeStubs = {
  "@/lib/constants": { __esModule: true, default: { gThenKeyDelay: 500 } },
  "@/hooks/Task Detail/useTimeTracking": {
    useTaskTime: () => ({
      data: {
        enabled: true,
        taskTotalSeconds: 90,
        otherEntriesSeconds: 90,
        activeRunningEntryCount: 0,
      },
      dataUpdatedAt: 0,
      isToggling: false,
      toggle: async () => {},
    }),
    useTimerNow: () => 0,
  },
  "@/components/Modals/TimeLog/TimeLogModal": { default: () => null },
  "@/components/Common/Tooltip": { default: () => null },
  "@/lib/errors/userError": { notifyError: noop },
  "../MainPageComponents": { TaskInfoRow: box, TaskInfoValue: box, LocalRightSideInfo: () => null },
};

function inDom(element) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: "https://app.hypertask.ai/detail/project-15/1",
  });
  global.window = dom.window;
  global.document = dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const reactRoot = createRoot(dom.window.document.getElementById("root"));
  act(() => reactRoot.render(element));
  return {
    root: dom.window.document.getElementById("root"),
    close() {
      act(() => reactRoot.unmount());
      dom.window.close();
    },
  };
}

test("inbox row archive and snooze icon buttons are named and reach a 24px target", () => {
  const markup = createFixture().render({ selected: true });
  const row = new JSDOM(markup).window.document.querySelector("#inbox-6883");
  const buttons = [...row.lastElementChild.querySelectorAll("button")];
  assert.equal(buttons.length, 2);
  assert.deepEqual(
    buttons.map((button) => button.getAttribute("aria-label")),
    ["Archive notification", "Snooze notification"],
  );
  for (const button of buttons) {
    assert.equal(svgHeight(button), INBOX_ICON);
    desktopTarget(button, INBOX_ICON);
  }
});

test("inbox bulk archive icon button is named and reaches a 24px target", () => {
  const source = fs.readFileSync(path.join(root, "src/app/inbox/Inbox.tsx"), "utf8");
  assert.match(source, /aria-label="Archive selected notifications"/);
  assert.match(source, /min-h-6 min-w-6 -m-\[3px\]/);
});

test("ticket header archive, snooze and done icon buttons are named and reach a 24px target", () => {
  const components = [
    ["src/components/PageComponents/TaskDetail/TaskOptions/ArchiveTaskNotifications.tsx", "Remove notification"],
    ["src/components/PageComponents/TaskDetail/TaskOptions/RemindMeTaskDetail.tsx", "Snooze"],
    ["src/components/PageComponents/TaskDetail/TaskOptions/MarkTaskAsDone.tsx", "Archive this task"],
  ];
  for (const [file, label] of components) {
    const Component = loadModule(file, ticketStubs).default;
    const mounted = inDom(
      React.createElement(Component, { isHeader: true, navigateToNextTask: noop, markAsDone: noop }),
    );
    const button = buttonNamed(mounted.root, label);
    assert.equal(svgHeight(button), HEADER_ICON, label);
    desktopTarget(button, HEADER_ICON);
    mounted.close();
  }
});

test("the inbox select toggle keeps its 15px box and gains a 24px hit area", () => {
  const SelectionCheckbox = loadModule("src/components/Common/selection-checkbox.tsx", {
    "@/utils/undoActions/helperFuncs": { cn: joinClasses },
  }).default;
  const mounted = inDom(
    React.createElement(SelectionCheckbox, { id: 1, isChecked: false, onClick: noop }),
  );
  const button = buttonNamed(mounted.root, "Select item");
  assert.equal(button.style.width, `${CHECKBOX_BOX}px`);
  assert.equal(button.style.height, `${CHECKBOX_BOX}px`);
  const hitArea = CHECKBOX_BOX + 2 * beforeInset(classNameOf(button));
  assert.ok(hitArea >= DESKTOP_TARGET, `hit area ${hitArea}px`);
  mounted.close();
});

test("phone ticket action circles reserve a 44px square hit area", () => {
  const { TOUCH_HALO } = loadModule("src/lib/configs/general.config.ts");
  const hitArea = PHONE_ACTION_BOX + 2 * beforeInset(TOUCH_HALO);
  assert.ok(hitArea >= PHONE_TARGET, `hit area ${hitArea}px`);
  const ShareTaskButton = loadModule(
    "src/components/PageComponents/TaskDetail/TaskOptions/ShareTaskButton.tsx",
    {
      ...ticketStubs,
      "@/lib/configs/general.config": { TOUCH_HALO },
      "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(true) },
      "@/lib/state": { useRecoilState: () => [null, noop] },
      "@/store": { showCommandsAtom: {}, inViewObjectAtom: {} },
    },
  ).default;
  const mounted = inDom(React.createElement(ShareTaskButton));
  const button = buttonNamed(mounted.root, "Share task");
  assert.ok(classNameOf(button).includes(TOUCH_HALO));
  mounted.close();
});

test("phone Start and Log time buttons reserve a 44px target and desktop stays compact", () => {
  const taskTime = "src/components/PageComponents/TaskDetail/TaskInfoColumn/TaskTime.tsx";
  const render = (isPhone) =>
    new JSDOM(
      `<div id="root">${renderToStaticMarkup(
        React.createElement(
          loadModule(taskTime, {
            ...timeStubs,
            "@/lib/contexts/mobileContext": { useMobileView: () => isPhone },
          }).default,
          { taskId: 1, ticketId: "HTPR-9885", title: "Targets" },
        ),
      )}</div>`,
    ).window.document.getElementById("root");
  const phone = render(true);
  for (const label of ["Start", "Log time"]) {
    const button = [...phone.querySelectorAll("button")].find(
      (candidate) => candidate.textContent.trim() === label,
    );
    assert.ok(button, label);
    assert.ok(axisMinimum(button, "h") >= PHONE_TARGET, `${label} height`);
    assert.ok(axisMinimum(button, "w") >= PHONE_TARGET, `${label} width`);
  }
  const desktop = render(false);
  const start = [...desktop.querySelectorAll("button")].find(
    (candidate) => candidate.textContent.trim() === "Start",
  );
  assert.equal(axisMinimum(start, "h"), 0);
});
