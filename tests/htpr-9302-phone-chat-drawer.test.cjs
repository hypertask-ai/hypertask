const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const DRAWER_FLAG = "htpr-9302-phone-chat-drawer";

function setupDom(url = "https://app.hypertask.ai/project") {
  const dom = new JSDOM('<div id="root"></div>', { url });
  const globals = ["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = globals.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]);
  global.window = dom.window;
  global.document = dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(global, "navigator", { configurable: true, value: dom.window.navigator });
  const cleanup = () => {
    for (const [key, descriptor] of previous) descriptor ? Object.defineProperty(global, key, descriptor) : delete global[key];
    dom.window.close();
  };
  return { dom, cleanup };
}

async function mountHeader({ mobile, drawer }) {
  const { cleanup: cleanupDom } = setupDom();
  const stamp = new Date().toISOString();
  const chats = [
    { id: "chat-budget", title: "Budget review", createdAt: stamp, updatedAt: stamp },
    { id: "chat-launch", title: "Launch plan", createdAt: stamp, updatedAt: stamp },
  ];
  const selected = [];
  const noop = () => {};
  const state = {
    sessions: chats,
    historySessions: chats,
    currentSession: chats[0],
    currentAiOption: {},
    isSidebarMode: true,
    runningSessionIds: [],
    selectSession: (id) => { selected.push(id); },
    togglePopover: noop,
    minimizeChat: noop,
    startNewSession: noop,
    deleteSession: noop,
    refreshHistorySessions: noop,
    loadMoreSessions: noop,
  };
  const atoms = { pinned: Symbol("pinned"), keepClosed: Symbol("keepClosed") };
  const { ChatHeader } = loadModule("src/components/AI_CHAT/ChatHeader.tsx", {
    react: React,
    "next/navigation": { usePathname: () => "/project", useRouter: () => ({ push: noop }), useSearchParams: () => new URLSearchParams() },
    "@/hooks/useFlag": { useFlag: (key) => key === DRAWER_FLAG && drawer },
    "@/hooks/General/useAiChatOpenPreferences": { useAiChatOpenPreferences: () => ({ enabled: false, values: {}, setPreference: noop }) },
    "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context": { useAiChatContext: () => state },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(mobile) },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/lib/configs/general.config": { MOBILE_TARGET: "min-h-[44px] min-w-[44px]" },
    "@/utils/undoActions/helperFuncs": { cn: (...values) => values.filter(Boolean).join(" ") },
    "@/lib/configs/aiTaskWriter.config": { aiTaskWriterConfig: { shortcutsAndTooltips: { ai_chat: { new_chat_button: () => ({}), minimize_button: () => ({}), toggle_sidebar_button: () => ({ text: "Sidebar" }), rename_chat_button: { text: "Rename chat" }, delete_chat_button: { text: "Delete chat" } } } } },
    "@/lib/aiChatDisplayMode": { buildFullScreenChatPath: () => "/chat" },
    "@/lib/aiModelOptions": { getMobileAiChatModelLabel: () => "AI" },
    "@/lib/state": {
      useRecoilState: (atom) =>
        atom === atoms.keepClosed
          ? [false, noop]
          : atom === atoms.pinned
            ? [false, noop]
            : [false, noop],
    },
    "@/store": { aiChatPinnedAtom: atoms.pinned, keepAiChatClosedAtom: atoms.keepClosed },
    "react-hot-toast": { __esModule: true, default: { error: noop } },
    "../Common/Tooltip": { __esModule: true, default: () => null },
    "./AgentSidebarChatCommands": { AgentSidebarChatCommands: () => null },
    "./AI_Tiptap_Container": { AI_Tiptap_Container: () => null, ChatScopeControl: () => null },
  });
  const container = document.getElementById("root");
  const renderer = createRoot(container);
  const sidebarChats = { projectId: 15, target: { kind: "ai" }, agents: [], onSelect: noop };
  await React.act(async () => renderer.render(React.createElement(ChatHeader, { sidebarChats })));
  const cleanup = async () => {
    await React.act(async () => renderer.unmount());
    cleanupDom();
  };
  return {
    container,
    selected,
    cleanup,
    click: (el) => React.act(async () => el.click()),
  };
}

async function openHeaderHistory(view) {
  const button = view.container.querySelector('[aria-label="Chat history"]');
  assert.ok(button);
  await view.click(button);
  return view.container.querySelector("#ai-chat-session-history");
}

test("phone flag on opens past chats in a side drawer and switches chats", async () => {
  const view = await mountHeader({ mobile: true, drawer: true });
  try {
    const history = await openHeaderHistory(view);
    assert.equal(history.getAttribute("role"), "dialog");
    assert.equal(history.getAttribute("aria-label"), "Past chats");
    assert.match(history.className, /\bfixed\b/);
    assert.match(history.className, /\bleft-0\b/);
    assert.doesNotMatch(history.className, /\babsolute\b/);
    assert.match(history.textContent, /Budget review/);
    assert.match(history.textContent, /Launch plan/);
    await view.click(history.querySelector('[data-chat-session-id="chat-launch"]'));
    assert.deepEqual(view.selected, ["chat-launch"]);
    assert.equal(view.container.querySelector('[role="dialog"][aria-label="Past chats"]'), null);
  } finally {
    await view.cleanup();
  }
});

test("phone flag off keeps the history dropdown over the chat", async () => {
  const view = await mountHeader({ mobile: true, drawer: false });
  try {
    const history = await openHeaderHistory(view);
    assert.equal(history.getAttribute("role"), null);
    assert.match(history.className, /\babsolute\b/);
    assert.match(history.className, /\bright-0\b/);
    assert.doesNotMatch(history.className, /\bfixed\b/);
    assert.match(history.textContent, /Launch plan/);
  } finally {
    await view.cleanup();
  }
});

test("desktop keeps the history dropdown when the phone drawer flag is on", async () => {
  const view = await mountHeader({ mobile: false, drawer: true });
  try {
    const history = await openHeaderHistory(view);
    assert.equal(history.getAttribute("role"), null);
    assert.match(history.className, /\babsolute\b/);
    assert.match(history.className, /\bleft-0\b/);
    assert.doesNotMatch(history.className, /\bdrawer\b/);
    assert.doesNotMatch(history.className, /\bfixed\b/);
    assert.match(history.textContent, /Launch plan/);
  } finally {
    await view.cleanup();
  }
});

test("phone flag on closes the past-chat drawer on backdrop tap and Escape", async () => {
  const view = await mountHeader({ mobile: true, drawer: true });
  try {
    const history = await openHeaderHistory(view);
    assert.match(history.className, /safe-area-inset-top/);
    assert.match(history.className, /safe-area-inset-left/);
    assert.match(history.className, /safe-area-inset-bottom/);
    const backdrop = [...view.container.querySelectorAll("div")].find((el) => el.getAttribute("aria-hidden") === "true" && el.className.includes("inset-0"));
    assert.ok(backdrop);
    assert.match(backdrop.className, /bg-black\/40/);
    await React.act(async () => {
      backdrop.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    });
    assert.equal(view.container.querySelector('[role="dialog"][aria-label="Past chats"]'), null);
    assert.deepEqual(view.selected, []);
    await openHeaderHistory(view);
    await React.act(async () => {
      document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    assert.equal(view.container.querySelector('[role="dialog"][aria-label="Past chats"]'), null);
    await openHeaderHistory(view);
    const closePastChats = view.container.querySelector('[aria-label="Close past chats"]');
    assert.ok(closePastChats);
    await view.click(closePastChats);
    assert.equal(view.container.querySelector('[role="dialog"][aria-label="Past chats"]'), null);
    assert.equal(document.activeElement, view.container.querySelector('[aria-label="Chat history"]'));
  } finally {
    await view.cleanup();
  }
});

async function mountFullScreenChat({ mobile, drawer }) {
  const { cleanup: cleanupDom } = setupDom("https://app.hypertask.ai/chat");
  const stamp = new Date().toISOString();
  const chats = [
    { id: "chat-budget", title: "Budget review", createdAt: stamp, updatedAt: stamp, hasMessages: true },
    { id: "chat-launch", title: "Launch plan", createdAt: stamp, updatedAt: stamp, hasMessages: true },
  ];
  const selected = [];
  const noop = () => {};
  const atoms = { width: Symbol("width"), scope: Symbol("scope"), folds: Symbol("folds"), pinned: Symbol("pinned"), explicit: Symbol("explicit"), user: Symbol("user") };
  const state = {
    activeSession: "chat-budget",
    currentSession: chats[0],
    showWelcomeScreen: false,
    deleteSession: noop,
    selectSession: (id) => { selected.push(id); },
    sessions: chats,
    historySessions: chats,
    sessionPagingEnabled: false,
    hasMoreSessions: false,
    isLoadingMoreSessions: false,
    pagingError: false,
    loadMoreSessions: noop,
    refreshHistorySessions: noop,
    startNewSession: noop,
    setChatMounted: noop,
    setShowAIChat: noop,
    setAiChatAutoOpenSuppressed: noop,
    editor: { commands: { focus: noop }, view: { dom: document.body, hasFocus: () => false } },
  };
  const { default: Chat } = loadModule("src/app/chat/Chat.tsx", {
    react: React,
    "next/navigation": { useRouter: () => ({ replace: noop }), useSearchParams: () => new URLSearchParams() },
    "./chatRailHelpers": loadModule("src/app/chat/chatRailHelpers.ts"),
    "@/hooks/MultiPages/AIChat/useChatShortcuts": { useChatShortcuts: () => ({ enabled: false }) },
    "@/lib/aiChat/chatShortcuts": { chatShortcutHint: () => "" },
    "@/components/Modals/OptionPicker": { default: () => null },
    "@/lib/flags/definitions/htpr-7766-chat-shortcuts": { HTPR_7766_CHAT_SHORTCUTS_FLAG: "htpr-7766-chat-shortcuts" },
    "@/lib/flags/definitions/htpr-9302-phone-chat-drawer": { HTPR_9302_PHONE_CHAT_DRAWER_FLAG: DRAWER_FLAG },
    "@/hooks/useFlag": { useFlag: (key) => key === DRAWER_FLAG && drawer },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(mobile) },
    "@/components/AI_CHAT/AI_Tiptap_Container": { AI_Tiptap_Container: () => null },
    "@/components/AI_CHAT/MessageList": { MessageList: () => null },
    "@/components/AI_CHAT/WelcomeScreen": { WelcomeScreen: () => null },
    "@/hooks/MultiPages/useGetAllTeamsMinimal": { useGetAllTeamsMinimal: () => ({ data: [] }) },
    "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context": { useAiChatContext: () => state },
    "@/lib/aiChat/railSectionFold": loadModule("src/lib/aiChat/railSectionFold.ts"),
    "@/lib/aiChatDisplayMode": loadModule("src/lib/aiChatDisplayMode.ts"),
    "@/lib/state": {
      useRecoilValue: () => ({ id: 6 }),
      useRecoilState: (atom) => [
        atom === atoms.width ? 280 : atom === atoms.scope ? null : atom === atoms.pinned ? [] : atom === atoms.folds ? [] : atom === atoms.explicit ? null : null,
        noop,
      ],
    },
    "@/store": {
      fullScreenChatRailWidthAtom: atoms.width,
      fullScreenChatScopeAtom: atoms.scope,
      aiChatCollapsedRailSectionsAtom: atoms.folds,
      aiChatPinnedSessionIdsAtom: atoms.pinned,
      aiChatExplicitOpenAtAtom: atoms.explicit,
      currentUserAtom: atoms.user,
    },
    "@/utils/aiChat/sortBoardsByRecent": { sortBoardsByRecent: (teams) => teams },
    "@/utils/undoActions/helperFuncs": { cn: (...values) => values.filter(Boolean).join(" ") },
    "@/utils/generateTime": { __esModule: true, default: () => "" },
    "lucide-react": require("lucide-react"),
  });
  const container = document.getElementById("root");
  const renderer = createRoot(container);
  await React.act(async () => renderer.render(React.createElement(Chat)));
  const cleanup = async () => {
    await React.act(async () => renderer.unmount());
    cleanupDom();
  };
  return { container, selected, cleanup, click: (el) => React.act(async () => el.click()) };
}

test("phone /chat opens the past-chat drawer, switches chats and closes it", async () => {
  const view = await mountFullScreenChat({ mobile: true, drawer: true });
  try {
    const button = view.container.querySelector('[aria-label="Chat history"]');
    assert.ok(button);
    await view.click(button);
    const drawer = view.container.querySelector("#ai-chat-phone-history");
    assert.ok(drawer);
    assert.equal(drawer.getAttribute("role"), "dialog");
    assert.equal(drawer.getAttribute("aria-label"), "Past chats");
    assert.match(drawer.className, /\bfixed\b/);
    assert.match(drawer.textContent, /New chat/);
    assert.match(drawer.textContent, /Launch plan/);
    assert.ok(drawer.querySelector('[aria-label="Close past chats"]'));
    const launch = [...drawer.querySelectorAll("li > div > button")].find((row) => row.textContent.includes("Launch plan"));
    assert.ok(launch);
    await view.click(launch);
    assert.deepEqual(view.selected, ["chat-launch"]);
    assert.equal(view.container.querySelector("#ai-chat-phone-history"), null);
  } finally {
    await view.cleanup();
  }
});

test("phone /chat flag off and desktop keep the existing rail", async () => {
  const phone = await mountFullScreenChat({ mobile: true, drawer: false });
  try {
    assert.equal(phone.container.querySelector('[aria-label="Chat history"]'), null);
    const aside = phone.container.querySelector("aside");
    assert.match(aside.className, /\bhidden\b/);
    assert.doesNotMatch(aside.className, /\bfixed\b/);
  } finally {
    await phone.cleanup();
  }
  const desktop = await mountFullScreenChat({ mobile: false, drawer: true });
  try {
    assert.equal(desktop.container.querySelector('[aria-label="Chat history"]'), null);
    const aside = desktop.container.querySelector("aside");
    assert.match(aside.className, /\bmd:flex\b/);
    assert.doesNotMatch(aside.className, /\bfixed\b/);
  } finally {
    await desktop.cleanup();
  }
});
