const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { mount } = require("./helpers/htpr-7260-ui.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

function atoms() {
  return {
    isAiChatSidebarModeAtom: { __name: "aiChatSidebar", __initial: false },
    isXScrollOnKanbanAtom: { __name: "xScroll", __initial: false },
    showAIChatInterfaceAtom: { __name: "aiChat", __initial: false },
    showCommandsAtom: { __name: "commands", __initial: { show: false } },
    showQuickTipsAtom: { __name: "quickTips", __initial: true },
    appShellRailAtom: { __name: "rail", __initial: false },
    currentUserAtom: { __name: "user", __initial: { id: 7 } },
  };
}

function renderQuickTips() {
  const commandToggles = [];
  const loaded = loadModule("src/components/Global/BottomSettings_QuickTips.tsx", {
    "@/store": atoms(),
    "@/lib/state": {
      useRecoilState: (atom) => React.useState(atom.__initial),
      useRecoilValue: (atom) => atom.__initial,
    },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/hooks/MultiPages/AIChat/useAiChatMainContentLayout": {
      useAiChatMainContentLayout: () => ({ mainContentWidth: "100%", sidebarRightOffsetPx: 0 }),
    },
    "@/hooks/RecoilRoot/useHypertasksRecoilStates": {
      default: () => ({
        toggleShowCommands() {
          commandToggles.push(true);
        },
        openShortcuts() {},
      }),
    },
    "@/hooks/MultiPages/HTC/useDarkMode": { default: () => ({ effectiveTheme: "light" }) },
    "@/hooks/General/useGetUserPreferences": {
      useGetUserPreferences: () => ({ data: { muteAnnouncements: true } }),
    },
    "@/lib/tutorial/learnTutorialState": {
      getLearnTutorialStorageKey: (id) => `learn-${id}`,
      isLearnTutorialEligiblePath: () => false,
    },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/lib/configs/general.config": { CLASS_NAME_CONSTANTS: { BOTTOM_HTC: "bottom-htc" } },
    "@/lib/configs/tooltip.config": {
      tooltipConfig: { settings: { gear_button: {}, htc_button: {}, ai_chat_button: {} } },
    },
    "@/assets/test.png": { default: { src: "/unseen.png" } },
    "@/assets/output-onlinetools 1.png": { default: { src: "/seen.png" } },
    "@/assets/HTC_without_text.png": { default: { src: "/htc.png" } },
    "next/image": { default: ({ alt }) => React.createElement("img", { alt: alt ?? "" }) },
    "next/navigation": {
      usePathname: () => "/project-15",
      useSearchParams: () => new URLSearchParams(""),
    },
    "lucide-react": {
      Settings: () => null,
      X: (props) => React.createElement("button", { ...props, "aria-label": "Dismiss tips" }),
    },
    "../Common/Tooltip": { default: () => null },
    "../Common/AIWriterButton": { default: () => null },
    "../Common/kbd": {
      default: ({ content, className }) =>
        React.createElement("kbd", { className, "data-key": content }, content),
    },
    "../ProviderGlobal/useGlobalUIState": {
      useGlobalUIState: () => ({ toggleAIChatInterface() {}, toggleAnnouncements() {} }),
    },
    "../Modals/Settings/settingsNavigation": {
      useSettingsNavigation: () => ({ openSettings() {} }),
    },
  });
  const ui = mount();
  const observer = global.ResizeObserver;
  global.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  ui.render(React.createElement(loaded.default, { announcements: [] }));
  return {
    container: ui.container,
    commandToggles,
    close() {
      ui.close();
      if (observer === undefined) delete global.ResizeObserver;
      else global.ResizeObserver = observer;
    },
  };
}

test("CircularActionButton buttons without text carry aria-label from tooltipText", () => {
  const view = renderQuickTips();
  try {
    const labeled = [...view.container.querySelectorAll("button.floating-action-button")]
      .map((button) => button.getAttribute("aria-label"))
      .filter(Boolean);
    assert.ok(labeled.includes("Hypertask Command"), "command button has an accessible name");
    assert.ok(labeled.includes("Settings"), "settings button has an accessible name");
  } finally {
    view.close();
  }
});

test("command center quick tip renders as a type=button control and toggles the palette", async () => {
  const view = renderQuickTips();
  try {
    const bar = view.container.querySelector(".quick-tips-bar");
    assert.ok(bar, "the quick tips bar renders");
    const commandTip = [...bar.querySelectorAll("button")].find((button) =>
      /command center/i.test(button.textContent ?? ""),
    );
    assert.ok(commandTip, "command center quick tip is a button");
    assert.equal(commandTip.tagName, "BUTTON");
    assert.equal(commandTip.getAttribute("type"), "button");
    assert.match(commandTip.className, /\bflex\b/);
    assert.match(commandTip.className, /\bcursor-pointer\b/);
    assert.match(commandTip.className, /\bhover:opacity-80\b/);
    assert.match(commandTip.className, /\bborder-0\b/);
    assert.match(commandTip.className, /\bbg-transparent\b/);
    assert.match(commandTip.className, /\bp-0\b/);
    await React.act(async () => commandTip.click());
    assert.equal(view.commandToggles.length, 1, "clicking the quick tip toggles the command center");
  } finally {
    view.close();
  }
});
