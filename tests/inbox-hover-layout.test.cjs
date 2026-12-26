const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const clsx = require("clsx");
const { twMerge } = require("tailwind-merge");
const { loadModule } = require("./helpers/loadModule.cjs");

const rowPath = "src/components/notifications/NotificationRow.tsx";

function createFixture() {
  const { window } = new JSDOM("");
  const empty = () => null;
  const tooltips = [];
  const mocks = {
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
    "../Common/Tooltip": { __esModule: true, default: (props) => { tooltips.push(props); return null; } },
    "../Common/UserAvatar": { __esModule: true, default: empty },
    "@/utils/undoActions/helperFuncs": { cn: (...args) => twMerge(clsx(args)) },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/nativeAgent/agentMessageEnvelope": { decodeAgentMessage: (text) => text },
    "@/utils/helperFunctions/helperFunctions": {
      convertToPlain: (html) => { const el = window.document.createElement("div"); el.innerHTML = html; return el.textContent; },
      returnIfModalOrInputActive: () => false,
    },
    "@/lib/waitingOn": { formatWaitingOnAge: () => "1 day" },
    "@/lib/constants": { __esModule: true, default: { PriorityConstants: [], EstimateConstants: [] } },
    "@/lib/contexts/Inbox/BulkSelectionContext": { useBulkSelectionContext: () => ({ selectedNotifications: [] }) },
    "next/navigation": { useRouter: () => ({ refresh() {} }) },
  };
  const cache = new Map();
  const options = { cache, globals: { window, document: window.document, DOMParser: window.DOMParser, console } };
  const Row = loadModule(rowPath, mocks, options).default;
  const { NotificationProvider } = loadModule("src/lib/contexts/NotificationContext.tsx", mocks, options);
  const Checkbox = loadModule("src/components/Common/selection-checkbox.tsx", mocks, options).default;
  const notification = {
    id: 6883, type: "Comment", userId: 1, seen: true,
    createdAt: new Date(Date.now() - 7 * 60 * 1000),
    fromUser: { displayName: "Sender" }, comment: { text: "Message preview that should never move on hover" },
    task: { title: "Inbox hover stability", ticketNumber: "HTPR-6883", taskLabels: [
      { label: { value: "hard" } }, { label: { value: "FEATURE" } },
    ] },
  };
  function render({ selected = false, disableButtons = false, selectedIds = [], type = "Comment", timestamp } = {}) {
    const item = { ...notification, type, commentId: type === "Mentioned" ? 6883 : undefined, ...(timestamp ? { createdAt: timestamp } : {}) };
    return renderToStaticMarkup(React.createElement(NotificationProvider, {
      notification: item, selectedSplit: "Important", isIbxSlctd: selectedIds.length > 0, selectedIds, displayAvatar: "Hide",
    }, React.createElement("div", { className: `group/selection_row relative flex items-center md:gap-[0px] md:border-l-4 md:pr-[48px] ${selected ? "md:bg-active-elementBg border-l-selected-item-border" : "md:border-l-transparent bg-transparent"}`, id: "selection-row" },
      React.createElement("div", { className: "inbox-row-gutter hidden shrink-0 items-center justify-end gap-2 pr-[1px] md:flex" },
        React.createElement(Checkbox, { isChecked: false, alwaysVisible: false, onClick() {} })),
      React.createElement("div", { className: "min-w-0 flex-1" }, React.createElement(Row, {
        selected, disableButtons, taskRef: { current: null }, index: 0,
        handleMouseEnter() {}, handleMouseLeave() {}, openTask() {}, markAsDone() {}, eHandler() {},
      })))));
  }
  return { render, tooltips };
}

module.exports = { createFixture, rowPath };

if (require.main === module) {
  const fixture = createFixture();
  const row = (options) => new JSDOM(fixture.render(options)).window.document.querySelector("#inbox-6883");
  const timestampSlot = (rendered) => rendered.lastElementChild.previousElementSibling;
  for (const enabled of [true]) {
    test("notification row keeps its inset and filled rounding", () => {
      const rendered = new JSDOM(createFixture(enabled).render()).window.document.querySelector("#inbox-6883");
      assert.ok(rendered.classList.contains("px-[20px]"));
      assert.ok(rendered.classList.contains("md:px-0"));
      assert.ok(rendered.classList.contains(enabled ? "rounded-[4px]" : "rounded-md"));
      assert.ok(!rendered.classList.contains(enabled ? "rounded-md" : "rounded-[4px]"));
    });
  }
  test("hover and keyboard selection keep the same four outer flex children", () => {
    const resting = row();
    const selected = row({ selected: true });
    assert.equal(resting.children.length, 4);
    assert.equal(selected.children.length, 4, "controls must not change the outer space-x sibling margins");
    assert.deepEqual([...selected.children].map((el) => el.className), [...resting.children].map((el) => el.className));
  });
  test("desktop timestamp and existing icons share one fixed non-shrinking slot", () => {
    const selected = row({ selected: true });
    const slot = timestampSlot(selected);
    assert.match(slot.className, /md:min-w-\[62px\]/);
    assert.match(slot.className, /md:shrink-0/);
    assert.match(slot.className, /hidden md:block/);
    assert.equal(slot.querySelectorAll("button").length, 2);
    assert.match(slot.querySelector("span").className, /md:invisible/);
    assert.equal(slot.querySelectorAll("svg").length, 2);
    assert.match(slot.querySelector("button").parentElement.className, /absolute right-0/);
  });
  test("row archive tooltip uses the normal label and E shortcut", () => {
    fixture.tooltips.length = 0;
    row({ selected: true });
    const archiveTooltip = fixture.tooltips.find(({ keyCombination }) => keyCombination?.includes("E"));
    assert.ok(archiveTooltip);
    assert.equal(archiveTooltip.text, "Archive");
    assert.deepEqual(Array.from(archiveTooltip.keyCombination), ["E"]);
  });
  test("disabled actions preserve the timestamp and bulk selection suppresses icons", () => {
    const disabled = row({ selected: true, disableButtons: true });
    const slot = timestampSlot(disabled);
    assert.equal(slot.querySelectorAll("button").length, 0);
    assert.doesNotMatch([...slot.querySelectorAll("span")].at(-1).className, /md:invisible/);
    const bulk = row({ selected: true, selectedIds: [6883] });
    assert.match(bulk.querySelector("button").parentElement.className, /!invisible/);
  });
}
