const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { drawFirstPicture } = require("./helpers/firstPicture.cjs");
const { mount } = require("./helpers/htpr-7260-ui.cjs");
const { loadModule } = require("./helpers/loadModule.cjs");

const ticket = {
  id: 31, projectId: 15, uniqueIndex: 31, ticketNumber: "htpr-31", title: "Short title", section: "Doing",
  description_: { content: "<p>Text</p>" }, createdAt: "2026-12-01T09:00:00.000Z",
  project: { title: "Product" }, assignees: [], taskLabels: [], user: { id: 7, displayName: "Ann" },
};

for (const onPhone of [true, false]) {
  test(`${onPhone ? "phone" : "desktop"}: a one-line title has the full page's height in the first picture`, () => {
    const title = drawFirstPicture({ task: ticket, onPhone }).querySelector("[data-testid=task-detail-title]");
    assert.match(title.getAttribute("style"), /min-height:\s*37px/);
  });
}

test("phone: the space kept for a summary that is still loading is as tall as the summary's row", () => {
  const phone = React.createContext(true);
  const nothing = { default: () => null };
  const TitleBar = loadModule("src/components/PageComponents/TaskDetail/TopRow/TaskDetailTitleContainer.tsx", {
    "@/lib/contexts/mobileContext": { MobileViewContext: phone },
    "@/lib/contexts/TaskDetail/TaskProvider": { useTaskContext: () => ({ currentTask: ticket, parsedTask: "{}", cachedLayout: false }) },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/hooks/General/useCopyURL": { default: () => ({}) },
    "@/components/Common/Tooltip": nothing,
    "@/components/Modals/Sheets/SummarySheet": { TaskSummaryMobile: () => null },
    "../TaskOptions/TaskOptions": nothing, "./TaskTitle": nothing, "./SubtaskLink": nothing, "./MobileTaskDueDate": nothing, "./TaskSummary": nothing,
  }).default;
  const page = new JSDOM(renderToString(React.createElement(TitleBar, { toggleDueDate() {} }))).window.document;
  const lineOfText = 21;
  const paddingAndBorders = 18;
  assert.equal(page.querySelector("[data-task-summary-slot]").className, `h-[${lineOfText + paddingAndBorders}px]`);
});

function shortcutBar(routePath) {
  const first = { aiChatSidebar: false, xScroll: false, aiChat: false, commands: { show: false }, quickTips: true, rail: true, user: { id: 7 } };
  const nothing = { default: () => null };
  return loadModule("src/components/Global/BottomSettings_QuickTips.tsx", {
    "@/store": {
      isAiChatSidebarModeAtom: "aiChatSidebar", isXScrollOnKanbanAtom: "xScroll", showAIChatInterfaceAtom: "aiChat",
      showCommandsAtom: "commands", showQuickTipsAtom: "quickTips", appShellRailAtom: "rail", currentUserAtom: "user",
    },
    "@/lib/state": { useRecoilState: (name) => React.useState(first[name]), useRecoilValue: (name) => first[name] },
    "@/hooks/RecoilRoot/useHypertasksRecoilStates": { default: () => ({ toggleShowCommands() {}, openShortcuts() {} }) },
    "@/hooks/General/useGetUserPreferences": { useGetUserPreferences: () => ({ data: { muteAnnouncements: true } }) },
    "@/lib/tutorial/learnTutorialState": { getLearnTutorialStorageKey: String, isLearnTutorialEligiblePath: () => false },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/lib/configs/general.config": { CLASS_NAME_CONSTANTS: {} },
    "@/lib/configs/tooltip.config": { tooltipConfig: { settings: { gear_button: {}, htc_button: {}, ai_chat_button: {} } } },
    "@/assets/test.png": { default: { src: "/unseen.png" } },
    "@/assets/output-onlinetools 1.png": { default: { src: "/seen.png" } },
    "next/image": nothing,
    "next/navigation": { usePathname: () => routePath, useSearchParams: () => new URLSearchParams("") },
    "../Common/Tooltip": nothing,
    "../Common/AIWriterButton": nothing,
    "../Common/CommandDoorButton": nothing,
    "../Common/kbd": nothing,
    "../ProviderGlobal/useGlobalUIState": { useGlobalUIState: () => ({ toggleAIChatInterface() {}, toggleAnnouncements() {} }) },
    "../Modals/Settings/settingsNavigation": { useSettingsNavigation: () => ({ openSettings() {} }) },
  }).default;
}

test("the shortcut bar follows the ticket on screen before the router does, and goes back with it", () => {
  const observer = global.ResizeObserver;
  global.ResizeObserver = class { observe() {} disconnect() {} };
  const view = mount();
  const goTo = (state, path) => React.act(() => {
    window.history.pushState(state, "", path);
    window.dispatchEvent(new window.Event("cached-task-detail-navigation"));
  });
  const bar = () => view.container.querySelector(".quick-tips-bar").textContent;
  try {
    view.render(React.createElement(shortcutBar("/project"), { announcements: [] }));
    assert.match(bar(), /quick add/);
    goTo({ cachedTaskDetail: { taskId: 31 } }, "/detail/project-15/31");
    assert.match(bar(), /task size/);
    assert.doesNotMatch(bar(), /quick add/);
    goTo({}, "/project?id=15");
    assert.match(bar(), /quick add/);
  } finally {
    view.close();
    if (observer === undefined) delete global.ResizeObserver;
    else global.ResizeObserver = observer;
  }
});

test("the shortcut bar goes back to the board's shortcuts while the router still names the ticket", () => {
  const observer = global.ResizeObserver;
  global.ResizeObserver = class { observe() {} disconnect() {} };
  const view = mount();
  try {
    window.history.replaceState({}, "", "/project?id=15");
    view.render(React.createElement(shortcutBar("/detail/project-15/31"), { announcements: [] }));
    assert.match(view.container.querySelector(".quick-tips-bar").textContent, /quick add/);
  } finally {
    view.close();
    if (observer === undefined) delete global.ResizeObserver;
    else global.ResizeObserver = observer;
  }
});
