const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const READ = "2026-12-01T10:00:00.000Z";
const comments = [{ id: "71" }, { id: "72" }];

async function openFromInbox(t, { newCommentIds = [], scrollSetting = "Bottom", lastReadAt = READ, query = "inboxFlow=true", beforeComments, firstPicture } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: `https://app.hypertask.ai/detail/project-7049/6777?${query}` });
  const { window } = dom;
  const scrolls = [];
  const page = { height: 3000, resize: () => {} };
  const globals = {
    window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true, MutationObserver: window.MutationObserver,
    ResizeObserver: class { constructor(callback) { page.resize = callback; } observe() {} disconnect() { page.resize = () => {}; } },
  };
  const previous = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(global, name, { configurable: true, writable: true, value });
  window.innerHeight = 900;
  Object.defineProperty(window, "scrollY", { get: () => scrolls.at(-1) ?? 0 });
  Object.defineProperty(window.document.documentElement, "scrollHeight", { get: () => page.height });
  window.scrollTo = ({ top }) => scrolls.push(top);
  window.HTMLElement.prototype.getClientRects = () => [{}];
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    return { top: (this.dataset.top ? Number(this.dataset.top) : 0) - window.scrollY, height: 100 };
  };
  const context = {
    descriptionStart: undefined, cachedEditorAfterPaint: true, scrollSetting, comments, newCommentIds, newCommentsLastReadAt: lastReadAt,
    virtualizeIndexes: { descriptionBottomVirtualIndex: 1, commentsStartVirtualIndex: 2, numberOfComments: 2 },
    visibleFeedItems: comments.map(({ id }, commentIndex) => ({ kind: "comment", id: `comment-${id}`, commentIndex })),
  };
  let commentsKnown;
  const { useFirstPaintThread } = loadModule("src/components/PageComponents/TaskDetail/CommentAndDescription/useFirstPaintThread.ts", {
    "next/navigation": { useSearchParams: () => new URLSearchParams(query) },
    "@/lib/contexts/TaskDetail/TaskProvider": { useTaskContext: () => ({ ...context, newCommentsSnapshotReady: React.useContext(Ready) }) },
    "@/hooks/Task Detail/taskDetailGlobalStateHelpers": { getVirtualItemKey: (index) => index },
  });
  const Ready = React.createContext(false);
  function Thread() {
    const { ticketStart, firstUnreadRowId } = useFirstPaintThread(false);
    return React.createElement("section", { "data-ticket-start": ticketStart },
      comments.map(({ id }, index) => React.createElement("p", { key: id, "data-top": 1500 + index * 600, "data-ticket-first-unread": `comment-${id}` === firstUnreadRowId || undefined })),
      React.createElement("form", { id: "comment", "data-top": 2700 }));
  }
  function Page() {
    const [ready, setReady] = React.useState(false);
    commentsKnown = () => setReady(true);
    return React.createElement(Ready.Provider, { value: ready }, React.createElement(Thread));
  }
  if (firstPicture) {
    loadModule("src/lib/taskDetail/holdTicketStart.ts").startTicketInPlace(true);
    if (firstPicture.gesture) window.dispatchEvent(new window.Event(firstPicture.gesture));
  }
  const root = createRoot(window.document.getElementById("root"));
  t.after(async () => {
    await React.act(async () => root.unmount());
    window.__ticketStart?.stop();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
    window.close();
  });
  await React.act(async () => root.render(React.createElement(Page)));
  assert.deepEqual(scrolls, [], "nothing moves while the comments are unknown");
  if (beforeComments) window.dispatchEvent(new window.Event(beforeComments));
  React.act(() => commentsKnown());
  return { scrolls, page, window };
}

test("a read ticket opened from the inbox is at its newest comment without waiting, and stays there while it grows", async (t) => {
  const { scrolls, page } = await openFromInbox(t);
  assert.deepEqual(scrolls, [2100]);
  page.height = 2500;
  page.resize();
  assert.deepEqual(scrolls, [2100, 1600]);
});

test("a ticket with an unread comment starts at that comment", async (t) => {
  const { scrolls } = await openFromInbox(t, { newCommentIds: [72] });
  assert.deepEqual(scrolls, [1800]);
});

test("a gesture ends the hold", async (t) => {
  const { scrolls, page, window } = await openFromInbox(t);
  window.dispatchEvent(new window.Event("wheel"));
  page.height = 2500;
  page.resize();
  assert.deepEqual(scrolls, [2100]);
});

test("the full page takes over from the first picture at the newest comment", async (t) => {
  const { scrolls } = await openFromInbox(t, { firstPicture: {} });
  assert.deepEqual(scrolls, [2100]);
});

for (const [name, options] of [
  ["someone who scrolls while the first picture shows", { firstPicture: { gesture: "wheel" } }],
  ["someone who already scrolls with a wheel", { beforeComments: "wheel" }],
  ["someone who already scrolls with a finger", { beforeComments: "touchmove" }],
  ["a ticket never read before", { lastReadAt: null }],
  ["someone who chose to start at the top", { scrollSetting: "None" }],
  ["a link to one comment", { query: "inboxFlow=true&commentId=comment-71" }],
]) {
  test(`${name} is not moved by the inbox start`, async (t) => {
    const { scrolls } = await openFromInbox(t, options);
    assert.deepEqual(scrolls, []);
  });
}
