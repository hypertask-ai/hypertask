const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const FLAG = "htpr-9830-tabular-chrome-stability";
const flagStub = (on) => ({ "@/hooks/useFlag": { useFlag: (key) => key === FLAG && on } });
const render = (element) => new JSDOM(renderToStaticMarkup(element)).window.document;
const noop = () => {};

test("the flag is an owner and QA improvement", () => {
  const { default: flag, HTPR_9830_TABULAR_CHROME_STABILITY_FLAG: key } = loadModule("src/lib/flags/definitions/htpr-9830-tabular-chrome-stability.ts");
  assert.equal(key, FLAG);
  assert.equal(flag.key, FLAG);
  assert.equal(flag.kind, "improvement");
  assert.equal(flag.defaultMode, "OWNER_AND_QA");
  assert.equal(flag.releaseRisk.risk, "small");
});

test("inbox split counts use same-width digits only with the flag on", () => {
  for (const on of [false, true]) {
    const { default: SplitTitle } = loadModule("src/components/notifications/inboxSplit/SplitTitle.tsx", {
      ...flagStub(on),
      "@/hooks/Inbox/useInboxZeroStyling": { useInboxZeroStyling: () => ({ classes: { textPrimary: "", textSecondary: "" } }) },
    });
    const doc = render(React.createElement(SplitTitle, { tab: { idx: 0, project: "Inbox", length: 12, hasUnseen: true }, isSelected: false, onClick: noop }));
    const count = [...doc.querySelectorAll("p")].find((node) => node.textContent === "12");
    assert.equal(count.classList.contains("tabular-nums"), on, count.className);
  }
});

test("My Tasks tab and overdue counts use same-width digits only with the flag on", () => {
  for (const on of [false, true]) {
    const { SplitTitle } = loadModule("src/components/Common/TaskRowComponents/TaskListRow.tsx", {
      ...flagStub(on),
      "@/components/Common/Tooltip": { default: () => null },
    });
    const doc = render(React.createElement(SplitTitle, { tab: { idx: 0, project: "Product", length: 10, hasUnseen: false, overdueCount: 4 }, isSelected: true, onClick: noop }));
    const count = [...doc.querySelectorAll("p")].find((node) => node.textContent === "10");
    const overdue = doc.querySelector('span[aria-label="4 overdue"]');
    assert.equal(count.classList.contains("tabular-nums"), on, count.className);
    assert.equal(overdue.classList.contains("tabular-nums"), on, overdue.className);
  }
});

test("the phone board picker count keeps a two-digit width only with the flag on", () => {
  for (const on of [false, true]) {
    const { MobileBoardViewPicker } = loadModule("src/components/Global/MobileBoardViewPicker.tsx", flagStub(on));
    const doc = render(React.createElement(MobileBoardViewPicker, {
      items: [{ id: "a", label: "Board", count: 9 }],
      activeViewId: "a",
      fallbackLabel: "Board",
      onSelect: noop,
      SheetComponent: () => null,
    }));
    const count = [...doc.querySelectorAll("span")].find((node) => node.textContent === "9");
    for (const name of ["tabular-nums", "min-w-[2ch]", "text-right"]) {
      assert.equal(count.classList.contains(name), on, `${name}: ${count.className}`);
    }
  }
});

test("the phone action row reserves the 44px control height only with the flag on", () => {
  const controls = {
    chatCleanup: false, mobileDictating: false, hasText: false, leadingControls: null, mobileModelControl: null,
    attachmentControl: null, contextControl: null, screenshotControl: null, recorder: null, streamControl: null, sendControl: null,
  };
  for (const on of [false, true]) for (const mobile of [false, true]) {
    const { AiChatComposerActionRow } = loadModule("src/components/AI_CHAT/AiChatComposerActionRow.tsx", flagStub(on));
    const row = render(React.createElement(AiChatComposerActionRow, { ...controls, mobile })).querySelector("[data-ai-chat-recorder-row]");
    assert.equal(row.classList.contains("min-h-11"), on && mobile, `flag ${on}, mobile ${mobile}: ${row.className}`);
  }
});

test("the 52px chat attachment thumbnail carries width and height only with the flag on", () => {
  const attachments = [{ fileSource: "https://files.hypertask.app/ai-chat/attachments/a.png", fileType: "image/png", fileName: "a.png" }];
  for (const on of [false, true]) {
    const { default: AttachmentView } = loadModule("src/components/Common/AttachmentsView/index.tsx", { ...flagStub(on), "@/styles/AttachmentView.scss": {} });
    const img = render(React.createElement(AttachmentView, { attachments, active: true, compact: true })).querySelector("img");
    assert.equal(img.getAttribute("width"), on ? "52" : null);
    assert.equal(img.getAttribute("height"), on ? "52" : null);
  }
});
