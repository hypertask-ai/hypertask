const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("native selection retains the existing AI stream and carries explicit board context", () => {
  assert.match(read("src/components/AI_CHAT/AI_Chat_Sidebar.tsx"), /latest\.selectSession\(nativeSessionId\)/);
  const send = read("src/hooks/MultiPages/AIChat/aiChatSend.ts");
  assert.match(send, /const sidebarHeaders = sidebarChatHeaders\(session\.id\)/);
  assert.match(send, /headers: \{[^]*?\.\.\.sidebarHeaders,/);
  for (const file of ["src/app/api/ai/chat/stream/route.ts", "src/app/api/ai/chat/cancel/route.ts", "src/app/api/ai-chat/add-message/route.ts", "src/app/api/ai-chat/all-sessions/route.ts"]) {
    assert.match(read(file), /loadSidebarChatRequest\(request,/);
  }
});

test("AI history and destructive AI actions cannot target a different hidden conversation", () => {
  const header = read("src/components/AI_CHAT/ChatHeader.tsx");
  assert.match(header, /const aiSessionActionsAvailable = !sidebarChats \|\| sidebarChats\.target\.kind === "ai"/);
  assert.match(header, /filter\(\(session\) => !filterAgentSessions \|\| !session\.agentId\)/);
  assert.match(header, /aiSessionActionsAvailable && \(\s*<MenuRow\s+icon=\{Trash2\}/);
  assert.match(read("src/components/AI_CHAT/AI_Chat_Sidebar.tsx"), /writeDraft\(currentUser\.id, \(selected\.agent\.draftKey \?\? selected\.agent\.id/);
});

test("activity stays standalone-only even when unrelated client flags are off", () => {
  const { useAgentChatState } = require("./task-route-loader.cjs").load("src/app/agents/chat/useAgentChatState.ts", {
    "@/hooks/General/useMobileVisualViewport": { useMobileVisualViewport: () => null },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/contexts/mobileContext": {},
    "@/lib/flags/keys": {},
    "@/lib/state": { useRecoilValue: () => false, useSetRecoilState: () => () => {} },
    "@/store": {},
    "next/navigation": { useRouter: () => ({}), useSearchParams: () => new URLSearchParams() },
    react: {
      useContext: () => false, useEffect: () => {},
      useRef: (current) => ({ current }),
      useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    },
  });
  const props = { currentUser: { id: 6 }, roomsEnabled: false };
  assert.equal(useAgentChatState(props).activityRowsEnabled, true);
  assert.equal(useAgentChatState({ ...props, embedded: { projectId: 15 } }).activityRowsEnabled, false);
});
