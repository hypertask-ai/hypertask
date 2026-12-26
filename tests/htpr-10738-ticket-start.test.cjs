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

test("a desktop ticket starts with the comment box in the middle", async (t) => {
  const page = openTicket(t, { thread: '<div id="comment"></div>' });
  page.tops.comment = [1500, 100];
  await page.arrive();
  assert.deepEqual(page.scrolls, [1150]);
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

test("a link to one comment keeps its own position", async (t) => {
  const page = openTicket(t, { hash: "#comment-2" });
  await page.arrive();
  assert.deepEqual(page.scrolls, []);
});
