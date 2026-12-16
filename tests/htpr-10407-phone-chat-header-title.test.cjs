const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const FULLSCREEN_FLAG = "htpr-8032-phone-chat-fullscreen";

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
  return { cleanup };
}

async function mountHeader({ mobile, fullscreen }) {
  const { cleanup: cleanupDom } = setupDom();
  const stamp = new Date().toISOString();
  const chats = [
    { id: "chat-budget", title: "Budget review", createdAt: stamp, updatedAt: stamp },
    { id: "chat-launch", title: "Launch plan", createdAt: stamp, updatedAt: stamp },
  ];
  const noop = () => {};
  const state = {
    sessions: chats,
    historySessions: chats,
    currentSession: chats[0],
    currentAiOption: {},
    isSidebarMode: true,
    runningSessionIds: [],
    selectSession: noop,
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
    "@/hooks/useFlag": { useFlag: (key) => key === FULLSCREEN_FLAG && fullscreen },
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
    "./AI_Tiptap_Container": { AI_Tiptap_Container: () => null, ChatScopeControl: () => React.createElement("div", { "data-chat-scope-control": "" }) },
  });
  const container = document.getElementById("root");
  const renderer = createRoot(container);
  const sidebarChats = { projectId: 15, target: { kind: "ai" }, agents: [], onSelect: noop };
  await React.act(async () => renderer.render(React.createElement(ChatHeader, { sidebarChats })));
  const cleanup = async () => {
    await React.act(async () => renderer.unmount());
    cleanupDom();
  };
  return { container, cleanup };
}

test("phone fullscreen renders ChatScopeControl outside the mobile header title row", async () => {
  const view = await mountHeader({ mobile: true, fullscreen: true });
  try {
    const mobileHeader = view.container.querySelector("[data-ai-chat-mobile-header]");
    const scopeControl = view.container.querySelector("[data-chat-scope-control]");
    assert.ok(mobileHeader);
    assert.ok(scopeControl);
    assert.equal(mobileHeader.contains(scopeControl), false);
  } finally {
    await view.cleanup();
  }
});
