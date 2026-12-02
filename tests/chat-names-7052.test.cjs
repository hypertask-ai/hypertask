const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createJiti } = require("jiti");

const root = path.resolve(__dirname, "..");
const jiti = createJiti(__filename, { alias: { "@": path.join(root, "src") } });
const names = jiti(path.join(root, "src/lib/ai/chatNames.ts"));
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

test("derives a plain-text title from the first message", () => {
  assert.equal(names.deriveChatTitle("  How do I   export\n my board? "), "How do I export my board?");
  assert.equal(names.deriveChatTitle("<p>Summarize <strong>this</strong> ticket</p>"), "Summarize this ticket");
  assert.equal(names.deriveChatTitle("**Plan** the [roadmap](https://x.test/a) for #launch with @Valentin"), "Plan the roadmap for launch with Valentin");
});

test("cuts long text at a word boundary with an ellipsis", () => {
  const title = names.deriveChatTitle("Please write a detailed summary of everything that happened on the marketing board last week");
  assert.ok(title.endsWith("..."));
  assert.ok(title.length <= names.CHAT_TITLE_MAX_LENGTH + 3);
  assert.equal(title, "Please write a detailed summary of everything that...");
  assert.equal(names.deriveChatTitle("a".repeat(80)), `${"a".repeat(50)}...`);
});

test("empty or markup-only text gives no title", () => {
  assert.equal(names.deriveChatTitle(""), "");
  assert.equal(names.deriveChatTitle(null), "");
  assert.equal(names.deriveChatTitle("<p> </p>"), "");
  assert.equal(names.firstMessageChatTitle("New AI Chat", "   ", {}), null);
});

test("fallback order before any message: ticket, then board, then default", () => {
  assert.equal(names.initialChatTitle({ taskTitle: "Fix login", boardName: "Web" }), "Fix login");
  assert.equal(names.initialChatTitle({ taskTitle: " ", boardName: "Web" }), "Web");
  assert.equal(names.initialChatTitle({}), null);
});

test("first message replaces the default or a ticket-name placeholder", () => {
  assert.equal(names.firstMessageChatTitle("New AI Chat", "Hello there", {}), "Hello there");
  assert.equal(names.firstMessageChatTitle("Fix login", "Why does it fail?", { taskTitle: "Fix login" }), "Why does it fail?");
  assert.equal(names.firstMessageChatTitle("Web", "Why?", { boardName: "Web" }), "Why?");
});

test("a manual rename is never overwritten", () => {
  assert.equal(names.firstMessageChatTitle("My own name", "Hello there", { taskTitle: "Fix login" }), null);
  assert.equal(names.isAutoChatTitle("My own name", {}), false);
});

test("server names chats where titles are written", () => {
  const create = read("src/app/api/ai-chat/create-session/route.ts");
  assert.match(create, /initialTitle = initialChatTitle\(\{ taskTitle: task\?\.title/);
  assert.doesNotMatch(create, /HTPR_7052_CHAT_NAMES_FLAG/);
  assert.match(create, /\.\.\.\(initialTitle \? \{ title: initialTitle \} : \{\}\)/);
  const stream = read("src/lib/ai/chatStream/chatNames.ts");
  assert.match(stream, /firstMessageChatTitle\(session\.title, input\.message, context\)/);
  assert.doesNotMatch(stream, /isFeatureEnabled/);
  const modelTurn = read("src/lib/ai/chatStream/modelTurn.ts");
  assert.match(modelTurn, /chatNameGuardTitle !== null/);
  assert.match(modelTurn, /chatNameGuardTitle === undefined \? \{\} : \{ title: chatNameGuardTitle \}/);
  assert.match(read("src/hooks/MultiPages/AIChat/useSessionAndChatHistory.ts"), /nameBoardRef\.current = scopedBoardId;/);
});
