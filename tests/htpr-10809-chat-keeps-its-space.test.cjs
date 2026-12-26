const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const { buildTicketSidebarBootScript } = loadModule("src/lib/ticketSidebarBoot.ts");
const { chatNavigationKey } = loadModule("src/lib/aiChat/chatNavigationState.ts");

function firstPicture(route, { board, open, width, viewport = 1600, prefs, tabOpen } = {}) {
  const script = buildTicketSidebarBootScript({ keepClosed: true, overlayTicket: true, autoOpenSwitches: true, manualChat: true, userId: 985 });
  const dom = new JSDOM(`<html><head><script>${script}</script></head><body></body></html>`, {
    url: `https://app.hypertask.ai${route}`, runScripts: "dangerously",
    beforeParse(window) {
      window.innerWidth = viewport;
      window.localStorage.setItem("recoil-persist", JSON.stringify({ aiChatSidebarWidthPx: width, aiChatAutoOpenPreferences: prefs && { 985: prefs } }));
      if (open !== undefined) window.localStorage.setItem(chatNavigationKey(985, board), JSON.stringify({ open }));
      if (tabOpen) window.sessionStorage.setItem("ht:aiChatOpen", "1");
    },
  });
  const { documentElement } = dom.window.document;
  const picture = [documentElement.dataset.ticketSidebar, documentElement.style.getPropertyValue("--ticket-sidebar-width")];
  dom.window.close();
  return picture;
}

for (const [route, board] of [["/inbox"], ["/my-tasks"], ["/calendar"], ["/project?id=7049", 7049], ["/project?id=7049&view=3", 7049], ["/detail/project-7049/6283", 7049]]) {
  test(`${route}: a chat that was left open has its space in the first picture`, () => {
    assert.deepEqual(firstPicture(route, { board, open: true }), ["reserved", "420px"]);
    assert.deepEqual(firstPicture(route, { board, open: true, width: 517 }), ["reserved", "517px"]);
    assert.equal(firstPicture(route, { tabOpen: true })[0], "reserved");
  });
  test(`${route}: a closed chat leaves no gap`, () => {
    assert.equal(firstPicture(route, { board, open: false })[0], "closed");
    assert.equal(firstPicture(route)[0], "closed");
    assert.equal(firstPicture(route, { board: 15, open: true })[0], "closed", "another board's chat does not count");
    const neverOpen = { aiChatOpenNewTickets: false, aiChatOpenTickets: false, aiChatOpenBoards: false };
    assert.equal(firstPicture(route, { board, open: true, prefs: neverOpen })[0], "closed");
  });
}

test("phones and pages without a side chat keep their layout", () => {
  assert.equal(firstPicture("/inbox", { open: true, viewport: 390 })[0], undefined);
  for (const route of ["/settings/profile", "/chat", "/inboxes"]) assert.equal(firstPicture(route, { open: true, tabOpen: true })[0], undefined, route);
});
