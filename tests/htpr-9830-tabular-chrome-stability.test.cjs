const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const render = (element) => new JSDOM(renderToStaticMarkup(element)).window.document;
const noop = () => {};

test("inbox split counts use same-width digits", () => {
  const { default: SplitTitle } = loadModule("src/components/notifications/inboxSplit/SplitTitle.tsx", {
    "@/hooks/Inbox/useInboxZeroStyling": { useInboxZeroStyling: () => ({ classes: { textPrimary: "", textSecondary: "" } }) },
  });
  const doc = render(React.createElement(SplitTitle, { tab: { idx: 0, project: "Inbox", length: 12, hasUnseen: true }, isSelected: false, onClick: noop }));
  const count = [...doc.querySelectorAll("p")].find((node) => node.textContent === "12");
  assert.equal(count.classList.contains("tabular-nums"), true, count.className);
});

test("My Tasks tab and overdue counts use same-width digits", () => {
  const { SplitTitle } = loadModule("src/components/Common/TaskRowComponents/TaskListRow.tsx", {
    "@/components/Common/Tooltip": { default: () => null },
  });
  const doc = render(React.createElement(SplitTitle, { tab: { idx: 0, project: "Product", length: 10, hasUnseen: false, overdueCount: 4 }, isSelected: true, onClick: noop }));
  const count = [...doc.querySelectorAll("p")].find((node) => node.textContent === "10");
  const overdue = doc.querySelector('span[aria-label="4 overdue"]');
  assert.equal(count.classList.contains("tabular-nums"), true, count.className);
  assert.equal(overdue.classList.contains("tabular-nums"), true, overdue.className);
});

test("the phone board picker count keeps a two-digit width", () => {
  const { MobileBoardViewPicker } = loadModule("src/components/Global/MobileBoardViewPicker.tsx");
  const doc = render(React.createElement(MobileBoardViewPicker, {
    items: [{ id: "a", label: "Board", count: 9 }],
    activeViewId: "a",
    fallbackLabel: "Board",
    onSelect: noop,
    SheetComponent: () => null,
  }));
  const count = [...doc.querySelectorAll("span")].find((node) => node.textContent === "9");
  for (const name of ["tabular-nums", "min-w-[2ch]", "text-right"]) {
    assert.equal(count.classList.contains(name), true, `${name}: ${count.className}`);
  }
});

test("the phone action row reserves the 44px control height", () => {
  const controls = {
    chatCleanup: false, mobileDictating: false, hasText: false, leadingControls: null, mobileModelControl: null,
    attachmentControl: null, contextControl: null, screenshotControl: null, recorder: null, streamControl: null, sendControl: null,
  };
  for (const mobile of [false, true]) {
    const { AiChatComposerActionRow } = loadModule("src/components/AI_CHAT/AiChatComposerActionRow.tsx");
    const row = render(React.createElement(AiChatComposerActionRow, { ...controls, mobile })).querySelector("[data-ai-chat-recorder-row]");
    assert.equal(row.classList.contains("min-h-11"), mobile, `mobile ${mobile}: ${row.className}`);
  }
});

test("the 52px chat attachment thumbnail carries width and height", () => {
  const attachments = [{ fileSource: "https://files.hypertask.app/ai-chat/attachments/a.png", fileType: "image/png", fileName: "a.png" }];
  const { default: AttachmentView } = loadModule("src/components/Common/AttachmentsView/index.tsx", { "@/styles/AttachmentView.scss": {} });
  const img = render(React.createElement(AttachmentView, { attachments, active: true, compact: true })).querySelector("img");
  assert.equal(img.getAttribute("width"), "52");
  assert.equal(img.getAttribute("height"), "52");
});
