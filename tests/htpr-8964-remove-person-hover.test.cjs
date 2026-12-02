const assert = require("node:assert/strict");
const test = require("node:test");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

const AGENT = "11111111-2222-3333-4444-555555555555";
const noop = () => {};
const pass = ({ children }) => children;

const floating = {
  useFloating: () => ({ refs: { setFloating: noop, setReference: noop, domReference: { current: null } }, context: {}, floatingStyles: {} }),
  useInteractions: () => ({ getReferenceProps: value => value, getFloatingProps: value => value }),
  FloatingFocusManager: pass,
  FloatingPortal: pass,
};
for (const key of ["autoUpdate", "flip", "offset", "shift", "useDismiss", "useFocus", "useRole"]) floating[key] = noop;

const mocks = () => ({
  "@/components/Common/UserAvatar": { default: () => null },
  "./TooltipPortal": { default: pass },
  "@/hooks/MultiPages/usePersonHovercard": { usePersonHovercard: () => ({ isFetching: true }) },
  "next/link": { default: "a" },
  "next/navigation": { usePathname: () => "/project/7049", useRouter: () => ({ replace: noop }) },
  "@/hooks/useFlag": { useFlag: () => false },
  "@/lib/state": { useSetRecoilState: () => noop },
  "@/store": { isAiChatSidebarModeAtom: "sidebar", aiChatAutoOpenSuppressedAtom: "suppressed", aiChatExplicitOpenAtAtom: "explicit", showAIChatInterfaceAtom: "open" },
  "@floating-ui/react": floating,
});

const mouseEvent = (window, type, pointerType) => {
  const event = new window.MouseEvent(type, { bubbles: type !== "pointerenter" && type !== "pointerleave" });
  if (pointerType) Object.defineProperty(event, "pointerType", { value: pointerType });
  return event;
};

const fire = (window, target, type, pointerType) =>
  React.act(async () => { target.dispatchEvent(mouseEvent(window, type, pointerType)); });

const withObserver = (view) => {
  const browser = view.container.ownerDocument.defaultView;
  const previous = new Map();
  for (const [name, value] of Object.entries({ MutationObserver: browser.MutationObserver, Element: browser.Element, Node: browser.Node })) {
    previous.set(name, Object.getOwnPropertyDescriptor(global, name));
    Object.defineProperty(global, name, { value, configurable: true, writable: true });
  }
  return () => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  };
};

test("an assignee or agent row opens no card on mouse hover, and still opens on tap", async () => {
  const view = mount();
  const { ParentPersonHovercard } = loader(mocks())("src/components/Common/PersonHovercard.tsx");
  view.render(React.createElement(ParentPersonHovercard, { projectId: 7049, subject: { kind: "agent", id: AGENT } }));
  const window = view.container.ownerDocument.defaultView;
  try {
    await fire(window, view.container, "pointerenter", "mouse");
    assert.doesNotMatch(view.container.textContent, /Loading contact/);
    assert.equal(view.container.getAttribute("aria-expanded"), "false");
    await fire(window, view.container, "click");
    assert.match(view.container.textContent, /Loading contact/);
    assert.equal(view.container.getAttribute("aria-expanded"), "true");
  } finally {
    view.close();
  }
});

test("a mentioned name opens no card on mouse hover, and still opens on tap", async () => {
  const view = mount();
  const restoreObserver = withObserver(view);
  const RichTextPersonHovercards = loader(mocks())("src/components/Common/RichTextPersonHovercards.tsx").default;
  view.render(React.createElement(RichTextPersonHovercards, { projectId: 7049 },
    React.createElement("span", { className: "mention", "data-label": `agent-${AGENT}` }, "Runner")));
  const window = view.container.ownerDocument.defaultView;
  try {
    const mention = view.container.querySelector(".mention");
    assert.equal(mention.getAttribute("aria-haspopup"), "dialog", view.container.innerHTML);
    await fire(window, mention, "pointerover", "mouse");
    assert.doesNotMatch(view.container.textContent, /Loading contact/, view.container.innerHTML);
    await fire(window, mention, "click");
    assert.match(view.container.textContent, /Loading contact/, view.container.innerHTML);
  } finally {
    restoreObserver();
    view.close();
  }
});
