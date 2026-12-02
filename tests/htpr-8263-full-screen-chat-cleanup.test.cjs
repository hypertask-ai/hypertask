const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('the full-screen header has no sparkle', () => {
  const chat = read('src/app/chat/Chat.tsx');
  assert.doesNotMatch(chat, /<Sparkles/, 'the header is the title only');
  assert.match(chat, /text-left text-content h-\[29px\] px-1`/, 'chat rows use the 29px row height');
  assert.match(chat, /className="space-y-2"/, 'chat rows use an 8px gap');
  assert.match(chat, /className="mb-\[16px\]"/, 'chat groups use a 16px gap');
  assert.match(chat, /<div className="px-2">/, 'the chat list has 16px padding');
  assert.match(chat, /className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 scrollbar-thin/, 'the scroll container keeps its style-token line');
});

test('desktop composer puts the mic left of Send', () => {
  const row = read('src/components/AI_CHAT/AiChatComposerActionRow.tsx');
  const desktopStart = row.lastIndexOf(') : (\n          <>');
  assert.ok(desktopStart >= 0, 'the desktop branch exists');
  const desktopBranch = row.slice(desktopStart);
  const order = ['{attachmentControl}', '{contextControl}', '{recorder}', '{streamControl}', '{sendControl}']
    .map((token) => desktopBranch.indexOf(token));
  assert.ok(order.every((index) => index >= 0), 'the desktop branch renders every control');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'order is attach, context, mic, stream, Send');
});

test('the text Send button keeps the mobile arrow and an icon fallback', () => {
  const button = read('src/components/AI_CHAT/SendMessageButton.tsx');
  assert.match(button, /aria-label=\{queueMode \? "Queue message" : label \? label : "Send message"\}/);
  assert.match(button, /bg-shadcn-primary px-2 text-dense text-primary-foreground/, 'the labelled Send keeps primary action styling');
  assert.match(button, /label && \(!mobile \|\| textOnMobile\) \? \(\s*<span>\{label\}<\/span>/, 'desktop renders the text label');
  assert.match(button, /: mobile \? \(\s*<SendArrow size=\{22\} \/>/, 'mobile keeps the arrow button');
  assert.match(button, /<Send size=\{16\} strokeWidth=\{1\.75\} \/>/, 'callers without a label keep the paper plane');
  const composer = read('src/components/AI_CHAT/AI_Tiptap_Container.tsx');
  assert.match(composer, /label="Send"/);
  assert.match(composer, /const fullScreenCleanup = pathname\?\.startsWith\("\/chat"\) \?\? false;/);
});

test('the full-screen placeholder loses the shortcut text and the focus hint becomes a tooltip', () => {
  const tiptap = read('src/hooks/MultiPages/AIChat/useAiTiptap.ts');
  assert.match(tiptap, /if \(fullScreenChatRef\.current \|\| oneComposerRef\.current\) return `Ask anything, @ for context`;/);
  assert.match(tiptap, /const pathname = usePathname\(\);\n  const fullScreenChat = \(pathname \?\? ""\)\.startsWith\("\/chat"\);/);
  assert.match(tiptap, /return `Focus with CTRL \+ Q, @ for context`;/, 'the docked chat keeps its placeholder');
  const composer = read('src/components/AI_CHAT/AI_Tiptap_Container.tsx');
  assert.match(composer, /`Focus · \$\{chatShortcutHint\("focus"\)\}`/);
});

test('dictation chrome is words-only: no device chevron, a Dictate tooltip and an elapsed pill', () => {
  const audio = read('src/components/RTE/Components/AudioButton.tsx');
  assert.match(audio, /\{!isMobileView && !hideDevicePicker && \(/, 'the device chevron is hidden only where the surface asks');
  assert.match(audio, /text=\{"Dictate"\}/);
  assert.match(audio, /\{isAiChat && \(\s*<span\s*data-ai-chat-recording-elapsed/);
  assert.match(audio, /const \[elapsedSeconds, setElapsedSeconds\] = useState\(0\);/);
  assert.match(audio, /\}, \[recording\]\);/, 'the timer ticks only while recording');
});
