const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const favicon = loadModule("src/lib/favicon/dynamicInboxFavicon.ts");
const flag = loadModule("src/lib/flags/definitions/htpr-9693-dynamic-inbox-favicon.ts");

const NEXT_ICON = '<link rel="icon" href="/favicon.ico?627c7a392ad2123b" type="image/x-icon" sizes="48x48">';
const flush = () => new Promise((resolve) => setImmediate(resolve));

function page() {
  const { document } = new JSDOM(`<!doctype html><html><head>${NEXT_ICON}<link rel="apple-touch-icon" href="/apple-touch-icon.png"></head><body></body></html>`).window;
  return { document, icon: document.querySelector('link[rel="icon"]'), touch: document.querySelector('link[rel="apple-touch-icon"]') };
}

function renderer() {
  const labels = [];
  const render = async (label) => {
    labels.push(label);
    return `data:image/png;base64,${Buffer.from(label).toString("base64")}`;
  };
  return { labels, render };
}

function deferredRenderer() {
  const pending = [];
  const render = (label) => new Promise((resolve) => pending.push({ label, resolve }));
  return { pending, render };
}

test("the badge label is empty at zero, the exact count up to 99, and 99+ above", () => {
  for (const count of [0, -3, Number.NaN]) assert.equal(favicon.inboxFaviconLabel(count), null);
  assert.equal(favicon.inboxFaviconLabel(1), "1");
  assert.equal(favicon.inboxFaviconLabel(42), "42");
  assert.equal(favicon.inboxFaviconLabel(99), "99");
  assert.equal(favicon.inboxFaviconLabel(100), "99+");
  assert.equal(favicon.inboxFaviconLabel(1500), "99+");
});

test("count 0 keeps the default icon with no badge and exposes the count", async () => {
  const { document, icon } = page();
  const { labels, render } = renderer();
  favicon.syncInboxFavicon(document, 0, render);
  await flush();
  assert.deepEqual(labels, []);
  assert.equal(icon.getAttribute("href"), "/favicon.ico?627c7a392ad2123b");
  assert.equal(icon.getAttribute("type"), "image/x-icon");
  assert.equal(icon.getAttribute(favicon.INBOX_FAVICON_COUNT_ATTRIBUTE), "0");
});

test("counts 1 to 99 draw the exact number on the tab icon", async () => {
  for (const count of [1, 7, 99]) {
    const { document, icon, touch } = page();
    const { labels, render } = renderer();
    favicon.syncInboxFavicon(document, count, render);
    await flush();
    assert.deepEqual(labels, [String(count)]);
    assert.equal(icon.getAttribute("href"), `data:image/png;base64,${Buffer.from(String(count)).toString("base64")}`);
    assert.equal(icon.getAttribute("type"), "image/png");
    assert.equal(icon.getAttribute(favicon.INBOX_FAVICON_COUNT_ATTRIBUTE), String(count));
    assert.equal(touch.getAttribute("href"), "/apple-touch-icon.png");
    assert.equal(touch.hasAttribute(favicon.INBOX_FAVICON_COUNT_ATTRIBUTE), false);
  }
});

test("counts above 99 draw 99+ and still expose the real count", async () => {
  const { document, icon } = page();
  const { labels, render } = renderer();
  favicon.syncInboxFavicon(document, 150, render);
  await flush();
  assert.deepEqual(labels, ["99+"]);
  assert.equal(icon.getAttribute(favicon.INBOX_FAVICON_COUNT_ATTRIBUTE), "150");
});

test("the icon follows live inbox changes and drops back to default at zero", async () => {
  const { document, icon } = page();
  const { labels, render } = renderer();
  let cancel = favicon.syncInboxFavicon(document, 3, render);
  await flush();
  assert.equal(icon.getAttribute(favicon.INBOX_FAVICON_COUNT_ATTRIBUTE), "3");
  cancel();
  cancel = favicon.syncInboxFavicon(document, 7, render);
  await flush();
  assert.deepEqual(labels, ["3", "7"]);
  assert.equal(icon.getAttribute(favicon.INBOX_FAVICON_COUNT_ATTRIBUTE), "7");
  cancel();
  favicon.syncInboxFavicon(document, 0, render);
  assert.equal(icon.getAttribute("href"), "/favicon.ico?627c7a392ad2123b");
  assert.equal(icon.getAttribute("type"), "image/x-icon");
  assert.equal(icon.getAttribute(favicon.INBOX_FAVICON_COUNT_ATTRIBUTE), "0");
});

test("a render that finishes after the count changed never overwrites the newer icon", async () => {
  const { document, icon } = page();
  const { pending, render } = deferredRenderer();
  const cancel = favicon.syncInboxFavicon(document, 5, render);
  cancel();
  favicon.syncInboxFavicon(document, 0, render);
  pending[0].resolve("data:image/png;base64,stale");
  await flush();
  assert.equal(icon.getAttribute("href"), "/favicon.ico?627c7a392ad2123b");
  assert.equal(icon.getAttribute(favicon.INBOX_FAVICON_COUNT_ATTRIBUTE), "0");
});

test("a failed render falls back to the default icon instead of a stale badge", async () => {
  const { document, icon } = page();
  const { render } = renderer();
  favicon.syncInboxFavicon(document, 4, render);
  await flush();
  favicon.syncInboxFavicon(document, 9, async () => { throw new Error("no canvas"); });
  await flush();
  assert.equal(icon.getAttribute("href"), "/favicon.ico?627c7a392ad2123b");
  assert.equal(icon.getAttribute("type"), "image/x-icon");
  assert.equal(icon.getAttribute(favicon.INBOX_FAVICON_COUNT_ATTRIBUTE), "9");
});

test("flag off restores the exact default icon and removes every marker", async () => {
  const { document, icon } = page();
  const { render } = renderer();
  favicon.syncInboxFavicon(document, 12, render);
  await flush();
  favicon.restoreDefaultFavicon(document);
  assert.equal(icon.outerHTML, page().icon.outerHTML);
  favicon.restoreDefaultFavicon(document);
  assert.equal(icon.outerHTML, page().icon.outerHTML);
});

test("the badge sits bottom-right, stays square for one digit and fits 99+ inside the icon", () => {
  function paint(label, measured) {
    const calls = [];
    const context = {
      clearRect: (...args) => calls.push(["clearRect", ...args]),
      drawImage: (...args) => calls.push(["drawImage", ...args.slice(1)]),
      beginPath: () => calls.push(["beginPath"]),
      roundRect: (...args) => calls.push(["roundRect", ...args]),
      fill: () => calls.push(["fill"]),
      fillText: (...args) => calls.push(["fillText", ...args]),
      measureText: () => ({ width: measured }),
    };
    favicon.paintInboxFavicon(context, {}, label);
    return calls;
  }
  const size = favicon.INBOX_FAVICON_SIZE;
  const one = paint("7", 19);
  assert.deepEqual(one.find(([name]) => name === "drawImage"), ["drawImage", 0, 0, size, size]);
  const [, left, top, width, height] = one.find(([name]) => name === "roundRect");
  assert.equal(width, height);
  assert.equal(left + width, size);
  assert.equal(top + height, size);
  const wide = paint("99+", 70);
  const [, wideLeft, , wideWidth] = wide.find(([name]) => name === "roundRect");
  assert.equal(wideLeft, 0);
  assert.equal(wideWidth, size);
  const [, text, , , maxWidth] = wide.find(([name]) => name === "fillText");
  assert.equal(text, "99+");
  assert.ok(maxWidth < size);
});

test("the flag is an improvement released to everyone", () => {
  assert.equal(flag.HTPR_9693_DYNAMIC_INBOX_FAVICON_FLAG, "htpr-9693-dynamic-inbox-favicon");
  assert.equal(flag.default.key, "htpr-9693-dynamic-inbox-favicon");
  assert.equal(flag.default.kind, "improvement");
  assert.equal(flag.default.defaultMode, "EVERYONE");
});

test("the app shell reads the same inbox count query as the sidebar badge, behind the flag", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/components/ProviderGlobal/GloablProviders.tsx"), "utf8");
  assert.match(source, /useFlag\(HTPR_9693_DYNAMIC_INBOX_FAVICON_FLAG\)/);
  assert.match(source, /useGetNotificationCount\(inboxFaviconAccountId,/);
  assert.match(source, /inboxFavicon\s*\?\s*\(\) => syncInboxFavicon\(document, inboxFaviconCount\.all\)\s*:\s*\(\) => restoreDefaultFavicon\(document\)/);
});
