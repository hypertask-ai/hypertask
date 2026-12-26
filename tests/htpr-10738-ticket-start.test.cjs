const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const START_SCRIPT = "src/lib/taskDetail/holdTicketStart.ts";
function ticketStartScript() {
  assert.ok(fs.existsSync(path.join(root, START_SCRIPT)), "the ticket page sets its start position before it is shown");
  return loadModule(START_SCRIPT).ticketStartScript();
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function openTicket(t, { hash = "", start = "bottom", thread = "" } = {}) {
  const dom = new JSDOM(`<main><div hidden id="arriving"><section data-ticket-start="${start}">${thread}</section></div></main>`, {
    url: `https://app.hypertask.ai/detail/project-7049/6777${hash}`, runScripts: "outside-only",
  });
  const { window } = dom;
  const page = { height: 3000, tops: {}, scrolls: [], resize: () => {} };
  window.innerHeight = 800;
  Object.defineProperty(window, "scrollY", { get: () => page.scrolls.at(-1) ?? 0 });
  Object.defineProperty(window.document.documentElement, "scrollHeight", { get: () => page.height });
  window.scrollTo = ({ top }) => page.scrolls.push(top);
  window.HTMLElement.prototype.getClientRects = function () { return this.closest("[hidden]") ? [] : [{}]; };
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const [top = 0, height = 0] = page.tops[this.id] ?? [];
    return { top: top - window.scrollY, height };
  };
  window.ResizeObserver = class { constructor(callback) { page.resize = callback; } observe() {} disconnect() { page.resize = () => {}; } };
  t.after(() => { window.__ticketStart?.stop(); dom.window.close(); });
  window.eval(ticketStartScript());
  page.arrive = async () => { window.document.getElementById("arriving").hidden = false; await settle(); };
  page.window = window;
  return page;
}

test("a read phone ticket is at its newest comment as soon as the thread arrives, and stays there while it grows", async (t) => {
  const page = openTicket(t);
  assert.deepEqual(page.scrolls, []);
  await page.arrive();
  assert.deepEqual(page.scrolls, [2200]);
  page.height = 3074;
  page.resize();
  assert.deepEqual(page.scrolls, [2200, 2274]);
});

test("the ticket page is shown only once all of the ticket is read, so the first picture is already in place", async () => {
  const React = require("react");
  const { renderToString } = require("react-dom/server");
  const inside = ({ children }) => children;
  const page = await loadModule("src/app/detail/[...slug]/page.tsx", {
    "./TaskDetailComp": { default: () => React.createElement("section", { "data-ticket-start": "bottom" }) },
    "../../unauthorized/page": { default: () => null },
    "@/components/Common/ServerDrawnBoundary": { default: inside },
    "@/lib/auth/accountSwitchRedirect": { switchToSiblingAccount: async () => {} },
    "@/lib/auth/serverUser": { requireServerCookieUser: async () => ({ id: 1 }) },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/lib/prisma": { default: {} },
    "@/utils/controllers/taskDetail/load": {
      parseDetailSlug: () => ({ projectId: 7049, uniqueIndex: 6777 }),
      fetchTaskDetail: async () => ({ id: 1, title: "Ticket", project: { team: {} } }),
      fetchCommentsForSlug: async () => [],
    },
    "@/lib/contexts/TaskDetail/TaskProvider": { TasksProvider: inside },
    "@/lib/contexts/TaskDetail/FollowersProvider": { FollowersProvider: inside },
    "@/utils/helperFunctions/TaskDetail": { processComments: () => ({}) },
    "@/utils/controllers/users/fetch_preferences": { fetchUserPreferenceController: async () => ({ res: { commentsStacked: false } }) },
    "@/utils/controllers/tasks/markRead": { getTaskReadStateLastReadAt: async () => null },
    "@/utils/controllers/comments/readReceipts": { filterCommentReadReceipts: async (data) => data },
    "@/lib/agentRuns/service": { listTaskAgentRunActivities: async () => [] },
    "@vercel/functions": { waitUntil: () => {} },
    "@/app/api/ai/_lib/taskSummaryFreshness": { requestTaskSummaryRefreshOnView: async () => "off" },
    "@/lib/ai/detailPageBoardActivity": { recordDetailPageBoardActivity: async () => {} },
    "next/navigation": { redirect: () => { throw new Error("Unexpected redirect"); } },
  }).default({ params: Promise.resolve({ slug: ["project-7049", "6777"] }), searchParams: Promise.resolve({}) });
  const { document } = new JSDOM(renderToString(React.createElement("html", null, React.createElement("head"), React.createElement("body", null, page)))).window;
  const wait = document.head.querySelector('link[rel="expect"][blocking="render"]');
  assert.ok(wait, "the browser is told in the head to wait");
  const { DOCUMENT_POSITION_FOLLOWING: after } = document;
  const end = document.querySelector(wait.getAttribute("href"));
  assert.equal(document.querySelector("section").compareDocumentPosition(end) & after, after);
});

test("the extra room under a long phone ticket appears without moving it", async (t) => {
  const page = openTicket(t);
  const arriving = page.window.document.getElementById("arriving");
  await page.arrive();
  arriving.dataset.ticketExtraRoom = "50";
  page.height = 3050;
  page.resize();
  assert.deepEqual(page.scrolls, [2200]);
});

test("a phone ticket has the extra room only once it is scrolled", () => {
  const React = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const Container = loadModule("src/components/PageComponents/TaskDetail/CommentAndDescription/BaseCommentAndDescriptionContainer.tsx", {
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(true) },
    "@/hooks/useFlag": { useFlag: () => true },
  }).default;
  const room = (showScrollToTop) => {
    const { document } = new JSDOM(renderToStaticMarkup(React.createElement(Container, { showScrollToTop }))).window;
    const thread = document.querySelector('[data-testid="ticket-thread"]');
    return { large: thread.classList.contains("xs:!pb-[100px]"), extra: thread.dataset.ticketExtraRoom };
  };
  assert.deepEqual(room(false), { large: false, extra: undefined });
  assert.deepEqual(room(true), { large: true, extra: "50" });
});

test("a desktop ticket starts with the comment box in the middle", async (t) => {
  const page = openTicket(t, { thread: '<div id="comment"></div>' });
  page.tops.comment = [1500, 100];
  await page.arrive();
  assert.deepEqual(page.scrolls, [1150]);
});

test("the space for the title is known before the ticket's own code runs, and follows the title", async (t) => {
  const page = openTicket(t);
  const { document } = page.window;
  let titleHeight = 109;
  Object.defineProperty(page.window.HTMLElement.prototype, "offsetHeight", { get() { return this.dataset.titleContainer ? titleHeight : 0; } });
  document.querySelector("section").insertAdjacentHTML("beforebegin", '<header data-title-container="title"></header>');
  const reserved = () => document.documentElement.style.getPropertyValue("--ticket-title-h");
  assert.equal(reserved(), "");
  await page.arrive();
  assert.equal(reserved(), "109px");
  titleHeight = 146;
  page.resize();
  assert.equal(reserved(), "146px");
});

test("an unread ticket starts a third of a screen above its first new comment", async (t) => {
  const page = openTicket(t, { start: "firstUnread", thread: '<div id="new" data-ticket-first-unread="true"></div>' });
  page.tops.new = [1000, 80];
  await page.arrive();
  assert.deepEqual(page.scrolls, [733]);
});

test("a touch before the thread arrives leaves the page to the reader", async (t) => {
  const page = openTicket(t);
  page.window.dispatchEvent(new page.window.Event("touchstart"));
  await page.arrive();
  page.resize();
  assert.deepEqual(page.scrolls, []);
});

for (const [link, start] of [["#comment-9", "bottom"], ["#comment-9", "top"], ["?commentId=comment-9", "top"]]) {
  test(`${link} starts with that comment in the middle on a ticket that starts at "${start}"`, async (t) => {
    const page = openTicket(t, { hash: link, start, thread: '<div id="linked" data-ticket-comment="9"></div><div id="comment"></div>' });
    page.tops = { linked: [1000, 80], comment: [2900, 100] };
    await page.arrive();
    assert.deepEqual(page.scrolls, [640]);
    page.tops.linked = [1040, 80];
    page.resize();
    assert.deepEqual(page.scrolls, [640, 680]);
  });
}

test("a link to a comment that is gone, or to something else, leaves the position to the app", async (t) => {
  for (const hash of ["#comment-2", "#attachments", "?commentId=nonsense"]) {
    const page = openTicket(t, { hash, thread: '<div id="linked" data-ticket-comment="9"></div>' });
    await page.arrive();
    assert.deepEqual(page.scrolls, [], hash);
  }
});

test("a ticket that opens at the top is not held", async (t) => {
  const page = openTicket(t, { start: "top" });
  await page.arrive();
  page.resize();
  assert.deepEqual(page.scrolls, []);
  assert.equal(page.window.__ticketStart.held, false);
});

test("measuring the comments does not move the page while its start is held, and corrects the scroll again once the reader scrolls", async (t) => {
  const { Virtualizer } = require("@tanstack/virtual-core");
  const page = openTicket(t);
  await page.arrive();
  const previous = Object.getOwnPropertyDescriptor(global, "window");
  Object.defineProperty(global, "window", { configurable: true, writable: true, value: page.window });
  t.after(() => { if (previous) Object.defineProperty(global, "window", previous); else delete global.window; });
  const { pauseScrollCorrectionWhileHeld } = loadModule(START_SCRIPT);
  const moves = [];
  const list = new Virtualizer({
    count: 8, estimateSize: () => 500, getScrollElement: () => page.window.document.querySelector("section"),
    observeElementRect: (_, report) => report({ width: 390, height: 844 }), observeElementOffset: (_, report) => report(2200, false),
    scrollToFn: (offset, { adjustments = 0 }) => moves.push(offset + adjustments),
  });
  list._willUpdate();
  list.getVirtualItems();
  moves.length = 0;
  pauseScrollCorrectionWhileHeld(list);
  list.resizeItem(0, 200);
  assert.deepEqual(moves, []);
  page.window.dispatchEvent(new page.window.Event("wheel"));
  pauseScrollCorrectionWhileHeld(list);
  list.resizeItem(1, 200);
  assert.equal(moves.length, 1);
});
