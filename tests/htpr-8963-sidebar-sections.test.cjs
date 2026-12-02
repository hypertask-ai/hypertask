const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.resolve(__dirname, "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

function railSectionShut(title, collapsed, searching) {
  return !searching && collapsed.includes(title);
}

test("a shut rail section stays shut and search opens it", () => {
  assert.equal(railSectionShut("Today", ["Today"], false), true);
  assert.equal(railSectionShut("Today", ["Today"], true), false);
  assert.equal(railSectionShut("Older", ["Today"], false), false);
  const chat = read("src/app/chat/Chat.tsx");
  assert.match(
    chat,
    /const shut = searchQuery\.trim\(\)\.length === 0 && collapsedRailSections\.includes\(group\.title\);/,
  );
});

test("the chat rail always toggles sections and pins survive reload", () => {
  const chat = read("src/app/chat/Chat.tsx");
  assert.match(chat, /aria-expanded=\{!shut\}/);
  assert.match(chat, /data-chat-rail-section=""/);
  assert.match(chat, /\{isPinned && \(/);
  assert.match(chat, /aria-label=\{isPinned \? "Unpin chat" : "Pin chat"\}/);
  assert.match(chat, /if \(!paged \|\| holdRailPaging \|\| !hasMoreSessions/);
  const store = read("src/store/index.ts");
  assert.match(
    store,
    /export const aiChatPinnedSessionIdsAtom = atom<string\[\]>\(\{[\s\S]*?effects_UNSTABLE: \[persistAtom\],/,
  );
  assert.match(
    store,
    /export const aiChatCollapsedRailSectionsAtom = atom<string\[\]>\(\{[\s\S]*?effects_UNSTABLE: \[persistAtom\],/,
  );
});
