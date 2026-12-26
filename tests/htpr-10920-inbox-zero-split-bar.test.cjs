const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const {
  hidesInboxZeroSplitTabs,
  inboxSplitBarSurface,
  inboxSplitGearColor,
  inboxSplitScrollButtonSurface,
} = loadModule("src/lib/inboxSplitTabs.ts");

test("the split bar stays see-through over the Inbox Zero photo, scrolled or not", () => {
  for (const contentGap of [false, true]) {
    for (const listScrolled of [false, true]) {
      assert.equal(inboxSplitBarSurface({ isInboxZero: true, contentGap, listScrolled }), "bg-transparent");
    }
  }
});

test("the split bar keeps its opaque background and scroll line when the split has rows", () => {
  for (const [contentGap, background] of [[true, "bg-taskDetailPage"], [false, "bg-containerBackground"]]) {
    assert.equal(inboxSplitBarSurface({ isInboxZero: false, contentGap, listScrolled: false }), background);
    assert.equal(
      inboxSplitBarSurface({ isInboxZero: false, contentGap, listScrolled: true }),
      `${background} shadow-[0_1px_0_0_var(--border-light-gray-thin)]`,
    );
  }
});

test("split bar controls turn white over the photo and keep theme colors elsewhere", () => {
  assert.equal(inboxSplitScrollButtonSurface(true), "border-white/20 bg-white/10 text-white backdrop-blur-sm");
  assert.match(inboxSplitScrollButtonSurface(false), /bg-containerBackground/);
  assert.equal(inboxSplitGearColor(true), "text-white/80 hover:text-white");
  assert.equal(inboxSplitGearColor(false), "text-text-light-gray");
});

test("tabs stay reachable while another split still has items", () => {
  const gate = { enabled: true, isInboxZero: true, unsavedCommentDrafts: 0 };
  assert.equal(hidesInboxZeroSplitTabs({ ...gate, splitLengths: [0, 2] }), false);
  assert.equal(hidesInboxZeroSplitTabs({ ...gate, splitLengths: [0, 0] }), true);
});

function unselectedLabelClass(isInboxZero) {
  const { useInboxZeroStyling } = loadModule("src/hooks/Inbox/useInboxZeroStyling.ts", {
    react: React,
    "@/lib/contexts/InboxZeroContext": { useInboxZero: () => ({ isInboxZero }) },
    "@/store": { showQuickTipsAtom: {} },
    "@/lib/state": { useRecoilState: () => [false, () => {}] },
  });
  const SplitTitle = loadModule("src/components/notifications/inboxSplit/SplitTitle.tsx", {
    react: React,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "@/hooks/Inbox/useInboxZeroStyling": { useInboxZeroStyling },
    "lucide-react": { Circle: () => null },
  }).default;
  const html = renderToStaticMarkup(React.createElement(SplitTitle, {
    tab: { idx: 0, project: "Mentions", length: 2, hasUnseen: true },
    isSelected: false,
    onClick: () => {},
  }));
  return new JSDOM(html).window.document.querySelector(".footer_tags").parentElement.className;
}

test("unselected split names are white over the photo and gray elsewhere", () => {
  assert.match(unselectedLabelClass(true), /text-white\/80/);
  assert.doesNotMatch(unselectedLabelClass(true), /text-text-light-gray/);
  assert.match(unselectedLabelClass(false), /text-text-light-gray/);
});
