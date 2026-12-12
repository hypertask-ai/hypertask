const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { loadModule, root } = require("./helpers/loadModule.cjs");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const { buildTicketSidebarBootScript } = loadModule("src/lib/ticketSidebarBoot.ts");

function boot(options = {}) {
  return buildTicketSidebarBootScript({ keepClosed: false, overlayTicket: false, ...options });
}

function firstPaint(script, { session = {}, storage = {} }) {
  const document = { documentElement: { style: { setProperty() {} }, setAttribute(name, value) { this[name] = value; } } };
  new Function("window", "document", "localStorage", "sessionStorage", "location", script)(
    { innerWidth: 1440 },
    document,
    { getItem: (key) => (key === "recoil-persist" ? JSON.stringify(storage) : null) },
    { getItem: (key) => (Object.hasOwn(session, key) ? session[key] : null) },
    { pathname: "/detail/project-15/2", search: "" },
  );
  return document.documentElement["data-ticket-sidebar"];
}

test("manual chat: the first paint of a ticket stays closed when this tab has the chat closed", () => {
  const state = firstPaint(boot({ manualChat: true }), { storage: { openAiChatByDefault: true, aiChatPinned: true } });
  assert.equal(state, "closed");
});

test("manual chat: a reload of a tab where the chat was open keeps it open", () => {
  const state = firstPaint(boot({ manualChat: true }), { session: { "ht:aiChatOpen": "1" }, storage: { aiChatAutoOpenSuppressed: true } });
  assert.notEqual(state, "closed");
});

test("manual chat: a saved keep-closed preference wins over this tab's open chat on first paint", () => {
  const switchless = { aiChatOpenNewTickets: false, aiChatOpenTickets: false, aiChatOpenBoards: false };
  const state = firstPaint(boot({ manualChat: true, autoOpenSwitches: true, userId: 7 }), {
    session: { "ht:aiChatOpen": "1" }, storage: { aiChatAutoOpenPreferences: { 7: switchless } },
  });
  assert.equal(state, "closed");
  const legacy = firstPaint(boot({ manualChat: true, keepClosed: true }), {
    session: { "ht:aiChatOpen": "1" }, storage: { keepAiChatClosed: true },
  });
  assert.equal(legacy, "closed");
});

test("manual chat: one auto-open switch back on restores the tab's first paint", () => {
  const state = firstPaint(boot({ manualChat: true, autoOpenSwitches: true, userId: 7 }), {
    session: { "ht:aiChatOpen": "1" },
    storage: { aiChatAutoOpenPreferences: { 7: { aiChatOpenNewTickets: false, aiChatOpenTickets: true, aiChatOpenBoards: false } } },
  });
  assert.notEqual(state, "closed");
});

test("the keep-closed preference is permanent and ready on first paint", () => {
  for (const saved of [false, true]) {
    const { useKeepAiChatClosed } = loadModule("src/hooks/General/useKeepAiChatClosed.ts", {
      "@/lib/state": { useRecoilValue: () => saved }, "@/store": { keepAiChatClosedAtom: "saved" },
    });
    assert.deepEqual(useKeepAiChatClosed(), { keepAiChatClosed: saved, ready: true });
  }
});

test("navigation never starts a chat session", () => {
  const source = read("src/hooks/MultiPages/AIChat/useAiChatSessions.ts");
  assert.match(source, /if \(!shouldLoadChatHistory \|\| manualChat\) return;/);
});

test("one conversation follows the user instead of the ticket", () => {
  const history = read("src/hooks/MultiPages/AIChat/useSessionAndChatHistory.ts");
  assert.match(history, /const selectionScope = manualChat \? `manual:\$\{teamKey \?\? "none"\}`/);
  assert.match(history, /const taskScopedHistory = isTaskScoped && !manualChat;/);
  const state = read("src/hooks/MultiPages/AIChat/useAiChatState.ts");
  assert.match(state, /if \(manualChat\) historyTaskId = undefined;/);
  assert.match(state, /useSessionAndChatHistory\(\s*historyTaskId,\s*shouldLoadChatHistory,\s*windowSecondary \|\| isDetailPage,\s*manualDockedChat \|\| parallelChatsEnabled \|\| multiChatWindowsEnabled,\s*manualDockedChat,\s*modelTeamId,\s*pinnedSessionId,\s*windowSecondary,?\s*\)/);
});

test("the new-ticket greeting lands in the conversation that is open, not a new thread", () => {
  const history = read("src/hooks/MultiPages/AIChat/useSessionAndChatHistory.ts");
  assert.match(history, /pendingComposeIntro && currentSession &&\s*\(manualChat \|\| \(isTaskScoped && taskId === pendingComposeIntro\.taskId/);
});
