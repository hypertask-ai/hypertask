const assert = require("node:assert/strict");
const test = require("node:test");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

const SIDEBAR_FLAG = "htpr-7518-agent-sidebar-chats";
const KEEP_FLAG = "htpr-9523-keep-linked-agent";
const LINKED_AGENT = "agent-two";
const FIRST_BOARD = 7049;
const RESOLVED_BOARD = 7050;
const noop = () => {};
const roster = [
  { id: "agent-one", displayName: "Runner", runtimeType: "EXTERNAL" },
  { id: LINKED_AGENT, displayName: "Linked runner", runtimeType: "EXTERNAL" },
  { id: "agent-native", displayName: "Native runner", runtimeType: "NATIVE" },
];

function sidebarUnderTest(state) {
  const seen = { header: null, posts: [], nativeChat: null };
  const source = loader({
    "react-hot-toast": { default: { error: noop } },
    "@/hooks/useFlag": { useFlag: (key) => key === KEEP_FLAG ? state.keepLinkedAgent ?? state.enabled : state.enabled },
    "@/hooks/MultiPages/AIChat/useChatShortcuts": { useChatShortcuts: () => ({ enabled: false }) },
    "@/lib/flags/keys": { HTPR_7518_AGENT_SIDEBAR_CHATS_FLAG: SIDEBAR_FLAG },
    "@/app/agents/chat/AgentChatClient": { default: () => null },
    "@/lib/agents/chatDrafts": { readDraft: () => "", writeDraft: noop },
    "@/lib/agents/chatViewerState": {
      getNativeSidebarChat: () => seen.nativeChat,
      setNativeSidebarChat: (next) => { seen.nativeChat = next; },
    },
    "@/utils/api/ai_chat/aiChatHelpers": { AI_Chat_API: { getSessionTranscript: async () => ({}) } },
    "@/store": { currentProjectAtom: "project", currentUserAtom: "user", aiChatSidebarWidthPxAtom: "width" },
    "next/navigation": { useSearchParams: () => new URLSearchParams(state.searchParams) },
    "@tanstack/react-query": { useQueryClient: () => ({ invalidateQueries: async () => {} }) },
    "@/lib/state": {
      useRecoilValue: (atom) => atom === "project" ? state.project : state.user,
      useRecoilState: () => [320],
    },
    "./MessageList": { MessageList: () => null },
    "./WelcomeScreen": { WelcomeScreen: () => null },
    "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context": {
      useAiChatContext: () => ({
        currentSession: { id: "general", agentId: null }, fileItems: [], resetFiles: noop, selectSession: noop,
        editor: { getHTML: () => "", getText: () => "", commands: { setContent: noop } }, showGeneralChat: async () => {}, startNewSession: async () => {},
      }),
    },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "./ChatHeader": { ChatHeader: (props) => { seen.header = props.sidebarChats; return null; } },
    "./AI_Tiptap_Container": { AI_Tiptap_Container: () => null },
    "./AiChatSidebarResizeHandle": { AiChatSidebarResizeHandle: () => null },
    "@/lib/configs/style.config": { AI_CHAT_SIDEBAR_MIN_PX: 280 },
    "@/utils/undoActions/helperFuncs": { cn: (...values) => values.flat().filter(Boolean).join(" ") },
  });
  return { Sidebar: source("src/components/AI_CHAT/AI_Chat_Sidebar.tsx").AI_Chat_Sidebar, seen };
}

async function sidebarSession(state) {
  const view = mount();
  const { Sidebar, seen } = sidebarUnderTest(state);
  const originalFetch = global.fetch;
  const flush = () => new Promise((resolve) => setTimeout(resolve, 25));
  global.fetch = async (url, options) => {
    if (options?.method === "POST") {
      seen.posts.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ success: true, session: { id: `session-${JSON.parse(options.body).agentId}` } }) };
    }
    if (state.holdRoster) return new Promise(() => {});
    return { ok: true, json: async () => ({ success: true, agents: roster }) };
  };
  const render = async () => {
    await React.act(async () => { view.render(React.createElement(Sidebar)); });
    await flush();
  };
  return {
    seen,
    render,
    loadedBoard: () => seen.header?.target,
    opening: () => view.container.querySelector('[aria-busy="true"]')?.textContent ?? null,
    close() { global.fetch = originalFetch; view.close(); },
  };
}

test("the sidebar load keeps a deep-linked agent chat selected on a cold page load", async () => {
  const state = {
    enabled: true, project: { id: FIRST_BOARD }, user: { id: 985 },
    searchParams: { sidebarAgent: LINKED_AGENT }, holdRoster: false,
  };
  const session = await sidebarSession(state);
  try {
    await session.render();
    assert.equal(session.loadedBoard().kind, "external-agent", "the link selects the named agent once the roster arrives");
    assert.equal(session.loadedBoard().agent.id, LINKED_AGENT);
    assert.deepEqual(session.seen.posts.map((body) => body.agentId), [LINKED_AGENT]);

    state.project = { id: RESOLVED_BOARD };
    state.holdRoster = true;
    await session.render();

    assert.equal(session.loadedBoard().kind, "external-agent", "the sidebar load must not fall back to the plain AI chat");
    assert.equal(session.loadedBoard().agent.id, LINKED_AGENT);
  } finally { session.close(); }
});

test("a native agent from a link keeps its route when the sidebar load resets", async () => {
  const state = {
    enabled: true, project: { id: FIRST_BOARD }, user: { id: 985 },
    searchParams: { sidebarAgent: "agent-native" }, holdRoster: false,
  };
  const session = await sidebarSession(state);
  try {
    await session.render();
    assert.equal(session.loadedBoard().kind, "native-agent");
    assert.equal(session.seen.nativeChat?.sessionId, "session-agent-native");

    state.user = { id: 2343 };
    state.holdRoster = true;
    await session.render();

    assert.equal(session.loadedBoard().kind, "native-agent", "the linked agent must stay selected");
    assert.equal(session.seen.nativeChat?.sessionId, "session-agent-native", "and keep its route, so a message cannot reach the plain AI chat");
  } finally { session.close(); }
});

test("opening the sidebar without a link still shows the plain AI chat", async () => {
  const state = {
    enabled: true, project: { id: FIRST_BOARD }, user: { id: 985 },
    searchParams: {}, holdRoster: false,
  };
  const session = await sidebarSession(state);
  try {
    await session.render();
    assert.equal(session.loadedBoard().kind, "ai");
    state.project = { id: RESOLVED_BOARD };
    state.holdRoster = true;
    await session.render();
    assert.equal(session.loadedBoard().kind, "ai");
    assert.deepEqual(session.seen.posts, []);
  } finally { session.close(); }
});

test("a cold link shows the agent chat opening, never the plain AI chat, until the linked agent is selected", async () => {
  const state = {
    enabled: true, project: { id: FIRST_BOARD }, user: { id: 985 },
    searchParams: { sidebarAgent: LINKED_AGENT }, holdRoster: true,
  };
  const session = await sidebarSession(state);
  try {
    await session.render();
    assert.equal(session.opening(), "Opening agent chat", "the roster is still loading, so the sidebar shows the agent chat opening");

    state.holdRoster = false;
    state.project = { id: RESOLVED_BOARD };
    await session.render();
    assert.equal(session.loadedBoard().kind, "external-agent");
    assert.equal(session.loadedBoard().agent.id, LINKED_AGENT);
    assert.equal(session.opening(), null, "the opening state ends once the linked agent is selected");
  } finally { session.close(); }
});

test("a link to an agent missing from the roster falls back to the plain AI chat", async () => {
  const state = {
    enabled: true, project: { id: FIRST_BOARD }, user: { id: 985 },
    searchParams: { sidebarAgent: "agent-gone" }, holdRoster: false,
  };
  const session = await sidebarSession(state);
  try {
    await session.render();
    assert.equal(session.loadedBoard().kind, "ai");
    assert.equal(session.opening(), null, "an unknown agent must not leave the sidebar opening forever");
    assert.deepEqual(session.seen.posts, []);
  } finally { session.close(); }
});

test("flag off keeps the previous reset: no opening state and the sidebar load returns to the plain AI chat", async () => {
  const state = {
    enabled: true, keepLinkedAgent: false, project: { id: FIRST_BOARD }, user: { id: 985 },
    searchParams: { sidebarAgent: LINKED_AGENT }, holdRoster: true,
  };
  const session = await sidebarSession(state);
  try {
    await session.render();
    assert.equal(session.opening(), null, "flag off never shows the agent chat opening");

    state.holdRoster = false;
    state.project = { id: RESOLVED_BOARD };
    await session.render();
    assert.equal(session.loadedBoard().kind, "external-agent");

    state.project = { id: FIRST_BOARD };
    state.holdRoster = true;
    await session.render();
    assert.equal(session.loadedBoard().kind, "ai", "flag off resets the linked agent on the sidebar load as before");
  } finally { session.close(); }
});

test("the fix ships as a small Everyone bugfix flag", () => {
  const flag = loader({})("src/lib/flags/definitions/htpr-9523-keep-linked-agent.ts");
  assert.equal(flag.HTPR_9523_KEEP_LINKED_AGENT_FLAG, KEEP_FLAG);
  assert.equal(flag.default.key, KEEP_FLAG);
  assert.equal(flag.default.kind, "bugfix");
  assert.equal(flag.default.defaultMode, "EVERYONE");
  assert.equal(flag.default.releaseRisk.risk, "small");
});
