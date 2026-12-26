const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("opens a full-screen phone chat that follows the keyboard and the safe areas", () => {
  const layout = read("src/components/AI_CHAT/AI_Chat_Layout.tsx");
  assert.match(layout, /useMobileVisualViewport\(\(isMbl\) && showAiChatInterface\)/);
  assert.match(layout, /data-ai-chat-phone-fullscreen/);
  assert.match(layout, /pt-\[env\(safe-area-inset-top\)\]/);
  assert.match(layout, /keyboardOpen \? "pb-0" : "pb-\[env\(safe-area-inset-bottom\)\]"/);
  assert.match(layout, /\$\{phoneViewport\.visibleHeight\}px`[\s\S]*?: "100dvh"/);
  assert.match(layout, /phoneChatScreen\(<ChatWindow \/>\)/);
  assert.match(layout, /phoneChatScreen\(<AI_Chat_Sidebar inOffcanvas \/>\)/);
  assert.doesNotMatch(layout, /AppSheet/);
});

test("the board picker is one small header chip and a link tap still closes the chat", () => {
  const header = read("src/components/AI_CHAT/ChatHeader.tsx");
  assert.match(header, /aria-label="Close AI chat"/);
  assert.match(header, /\(!pathname\?\.startsWith\("\/chat"\)\) && \(!sidebarChats \|\| sidebarChats\.target\.kind === "ai"\) && \([\s\S]*<ChatScopeControl[\s\S]*compact/);
  assert.match(header, /"z-sticky flex h-11 shrink-0 items-center gap-1 px-2 text-white-black"/);
  const chip = read("src/components/AI_CHAT/ChatScopeChip.tsx");
  assert.match(chip, /const small = compact;/);
  const smallClass = chip.match(/small\s*\?\s*"([^"]+)"/);
  assert.ok(smallClass);
  assert.match(smallClass[1], /max-w-32/);
  assert.doesNotMatch(smallClass[1], /h-11|Context/);
  const composer = read("src/components/AI_CHAT/AI_Tiptap_Container.tsx");
  assert.match(composer, /!\(\(isMbl\) && !controlledComposer\)/);
  assert.match(composer, /\(isMbl\) \? " shrink-0"/);
  assert.match(composer, /data-ai-chat-phone-board-chip=\{smallChip \|\| undefined\}/);
  const item = read("src/components/AI_CHAT/MessageItem.tsx");
  assert.match(item, /\(isMbl\) && message\.role === "human"/);
  assert.match(item, /w-fit max-w-xs/);
  assert.match(item, /if \(isMbl && showAiChatInterface\) togglePopover\(\);/);
  const list = read("src/components/AI_CHAT/MessageList.tsx");
  assert.match(list, /\(isMbl\) \? "space-y-3" : "space-y-2"/);
});
