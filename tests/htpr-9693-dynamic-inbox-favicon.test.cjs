const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const favicon = loadModule("src/lib/favicon/dynamicInboxFavicon.ts");
const flag = loadModule("src/lib/flags/definitions/htpr-9693-dynamic-inbox-favicon.ts");

const COUNT = favicon.INBOX_FAVICON_COUNT_ATTRIBUTE;
const DEFAULT_HREF = "/favicon.ico?627c7a392ad2123b";
const flush = () => new Promise((resolve) => setImmediate(resolve));
const badge = (label) => `data:image/png;base64,${Buffer.from(label).toString("base64")}`;

function page() {
  const head = `<link rel="icon" href="${DEFAULT_HREF}" type="image/x-icon" sizes="48x48"><link rel="apple-touch-icon" href="/apple-touch-icon.png">`;
  const { document } = new JSDOM(`<!doctype html><html><head>${head}</head><body></body></html>`).window;
  return { document, icon: document.querySelector('link[rel="icon"]'), touch: document.querySelector('link[rel="apple-touch-icon"]') };
}

function renderer() {
  const labels = [];
  const pending = [];
  const render = async (label) => {
    labels.push(label);
    return badge(label);
  };
  const deferred = (label) => new Promise((resolve) => pending.push({ label, resolve }));
  return { labels, pending, render, deferred };
}

const assertDefault = (icon, count) => {
  assert.equal(icon.getAttribute("href"), DEFAULT_HREF);
  assert.equal(icon.getAttribute("type"), "image/x-icon");
  assert.equal(icon.getAttribute(COUNT), count);
};

test("count 0 keeps the default icon, 1 to 99 draw the number and above 99 draws 99+", async () => {
  for (const count of [0, -3, Number.NaN]) assert.equal(favicon.inboxFaviconLabel(count), null);
  const { document, icon } = page();
  const { labels, render } = renderer();
  favicon.syncInboxFavicon(document, 0, render);
  await flush();
  assert.deepEqual(labels, []);
  assertDefault(icon, "0");
  for (const [count, label] of [[1, "1"], [42, "42"], [99, "99"], [100, "99+"], [1500, "99+"]]) {
    const tab = page();
    favicon.syncInboxFavicon(tab.document, count, render);
    await flush();
    assert.equal(labels.at(-1), label);
    assert.equal(tab.icon.getAttribute("href"), badge(label));
    assert.equal(tab.icon.getAttribute("type"), "image/png");
    assert.equal(tab.icon.getAttribute(COUNT), String(count));
    assert.equal(tab.touch.getAttribute("href"), "/apple-touch-icon.png");
  }
});

test("the icon follows live inbox changes, ignores stale renders and falls back on failure", async () => {
  const { document, icon } = page();
  const { labels, render, pending, deferred } = renderer();
  let cancel = favicon.syncInboxFavicon(document, 3, render);
  await flush();
  cancel();
  cancel = favicon.syncInboxFavicon(document, 7, render);
  await flush();
  assert.deepEqual(labels, ["3", "7"]);
  assert.equal(icon.getAttribute(COUNT), "7");
  cancel();
  favicon.syncInboxFavicon(document, 9, async () => { throw new Error("no canvas"); });
  await flush();
  assertDefault(icon, "9");
  favicon.syncInboxFavicon(document, 5, deferred)();
  favicon.syncInboxFavicon(document, 0, render);
  pending[0].resolve(badge("stale"));
  await flush();
  assertDefault(icon, "0");
});

test("flag off restores the exact default icon and removes every marker", async () => {
  const { document, icon } = page();
  favicon.syncInboxFavicon(document, 12, renderer().render);
  await flush();
  favicon.restoreDefaultFavicon(document);
  favicon.restoreDefaultFavicon(document);
  assert.equal(icon.outerHTML, page().icon.outerHTML);
  assert.equal(flag.default.key, "htpr-9693-dynamic-inbox-favicon");
  assert.equal(flag.default.kind, "improvement");
  assert.equal(flag.default.defaultMode, "OWNER_AND_QA");
});

test("the badge sits bottom-right, stays square for one digit and fits 99+ inside the icon", () => {
  const paint = (label, width) => {
    const calls = {};
    const record = (name) => (...args) => {
      calls[name] = args;
    };
    const context = { measureText: () => ({ width }), beginPath() {}, fill() {} };
    for (const name of ["clearRect", "drawImage", "roundRect", "fillText"]) context[name] = record(name);
    favicon.paintInboxFavicon(context, {}, label);
    return calls;
  };
  const size = favicon.INBOX_FAVICON_SIZE;
  const one = paint("7", 19);
  assert.deepEqual(one.drawImage.slice(1), [0, 0, size, size]);
  const [left, top, width, height] = one.roundRect;
  assert.deepEqual([width, left + width, top + height], [height, size, size]);
  const wide = paint("99+", 70);
  assert.deepEqual([wide.roundRect[0], wide.roundRect[2]], [0, size]);
  assert.equal(wide.fillText[0], "99+");
  assert.ok(wide.fillText[3] < size);
});

async function mountInboxFavicon({ accountId = 7, enabled = true, count, render }) {
  const { document, icon } = page();
  const previous = ["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  Object.assign(global, { window: document.defaultView, document, IS_REACT_ACT_ENVIRONMENT: true });
  const queries = [];
  const { default: InboxFavicon } = loadModule("src/components/InboxFavicon/InboxFavicon.ts", {
    "next/navigation": { usePathname: () => "/inbox" },
    "@/hooks/Inbox/useGetNotifications": {
      useGetNotificationCount: (id, options) => {
        queries.push({ accountId: id, ...options });
        return { data: { all: count } };
      },
    },
    "@/lib/favicon/dynamicInboxFavicon": { ...favicon, syncInboxFavicon: (doc, value) => favicon.syncInboxFavicon(doc, value, render) },
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await React.act(async () => root.render(React.createElement(InboxFavicon, { accountId, enabled })));
  const unmount = async () => {
    await React.act(async () => root.unmount());
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  };
  return { icon, queries, unmount };
}

test("unmounting on /share or flag off restores the default icon, even after a late render", async () => {
  const mounted = await mountInboxFavicon({ count: 12, render: renderer().render });
  await flush();
  assert.deepEqual(mounted.queries.at(-1), { accountId: 7, enabled: true });
  assert.equal(mounted.icon.getAttribute("href"), badge("12"));
  await mounted.unmount();
  assert.equal(mounted.icon.outerHTML, page().icon.outerHTML);
  const { pending, deferred } = renderer();
  const late = await mountInboxFavicon({ count: 5, render: deferred });
  await late.unmount();
  pending[0].resolve(badge("stale"));
  await flush();
  assert.equal(late.icon.outerHTML, page().icon.outerHTML);
});

test("guests and a not yet started app never load the inbox count", async () => {
  for (const props of [{ accountId: 0, enabled: true }, { accountId: 7, enabled: false }]) {
    const { queries, unmount } = await mountInboxFavicon({ ...props, count: 0, render: renderer().render });
    assert.equal(queries.at(-1).enabled, false);
    await unmount();
  }
});
