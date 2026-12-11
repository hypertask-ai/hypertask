const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

const { loadModule } = require("./helpers/loadModule.cjs");

let activeAccountId = 6;
const stubs = {
  "@/lib/auth/accounts": {
    getActiveAccountId: () => activeAccountId,
  },
};
const cache = new Map();
const load = (file) => loadModule(file, stubs, { cache });

const {
  buildFigmaEmbedSrc,
  extractFigmaUrlFromEmbedSrc,
  loadFigmaPreview,
  normalizeFigmaCacheKeyUrl,
  parseFigmaDisplayTitle,
  replaceFigmaEmbedsWithPlaceholders,
} = load("src/lib/figma/figmaCard.ts");
const { createFigmaCardElement, hydrateFigmaCards } = load(
  "src/components/RTE/Extensions/FigmaTiptap/figmaCardElement.ts",
);
const { Figma } = load("src/components/RTE/Extensions/FigmaTiptap/index.ts");
const { FIGMA_CONNECTION_VERSION_COOKIE } = load("src/lib/figma/paths.ts");

const KEY = "abcdefghijklmnopqrstuv";
const FIGMA = `https://www.figma.com/design/${KEY}/Checkout-flow?node-id=12-34&t=abc`;

const withDom = async (run, url = "https://app.hypertask.ai/detail/project-15/6690") => {
  const dom = new JSDOM("<!doctype html><body></body>", { url });
  const originals = {
    document: global.document,
    window: global.window,
    fetch: global.fetch,
    IntersectionObserver: global.IntersectionObserver,
  };
  const restore = (key) => {
    if (originals[key] === undefined) delete global[key];
    else global[key] = originals[key];
  };
  global.document = dom.window.document;
  global.window = dom.window;
  try {
    return await run(dom);
  } finally {
    restore("document");
    restore("window");
    restore("fetch");
    restore("IntersectionObserver");
    dom.window.close();
  }
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

const frameResponse = (body = Response.json({})) => async () => body;

test("extracts the figma url from stored embed sources", () => {
  assert.equal(
    extractFigmaUrlFromEmbedSrc(
      `https://www.figma.com/embed?embed_host=tiptap&url=${encodeURIComponent(FIGMA)}`,
    ),
    FIGMA,
  );
  assert.equal(extractFigmaUrlFromEmbedSrc(FIGMA), FIGMA);
  assert.equal(extractFigmaUrlFromEmbedSrc("https://evil.example/embed?url=x"), null);
  assert.equal(extractFigmaUrlFromEmbedSrc("https://figma.com.evil.example/embed"), null);
  assert.equal(extractFigmaUrlFromEmbedSrc("http://www.figma.com/design/abc"), null);
  assert.equal(extractFigmaUrlFromEmbedSrc("https://www.figma.com/embed"), null);
  assert.equal(extractFigmaUrlFromEmbedSrc("not a url"), null);
});

test("parses a readable title from the file slug", () => {
  assert.equal(
    parseFigmaDisplayTitle(`https://www.figma.com/design/${KEY}/Checkout%20flow-v2`),
    "Checkout flow v2",
  );
  assert.equal(parseFigmaDisplayTitle(`https://www.figma.com/file/${KEY}/Settings`), "Settings");
  assert.equal(parseFigmaDisplayTitle(`https://www.figma.com/proto/${KEY}/Onboarding`), "Onboarding");
  assert.equal(parseFigmaDisplayTitle(`https://www.figma.com/board/${KEY}/Roadmap`), "Roadmap");
  assert.equal(parseFigmaDisplayTitle(`https://www.figma.com/design/${KEY}`), "Figma design");
  assert.equal(parseFigmaDisplayTitle("https://example.com/design/x/Title"), "Figma design");
  assert.equal(parseFigmaDisplayTitle("nonsense"), "Figma design");
});

test("normalizes file key and node id for stable cache keys", () => {
  assert.equal(
    normalizeFigmaCacheKeyUrl(`${FIGMA}&m=dev`),
    `https://www.figma.com/design/${KEY}?node-id=12-34`,
  );
  assert.equal(
    normalizeFigmaCacheKeyUrl(`https://www.figma.com/design/${KEY}/Slug?t=zzz`),
    `https://www.figma.com/design/${KEY}`,
  );
  assert.equal(
    normalizeFigmaCacheKeyUrl(`https://www.figma.com/community/file/123`),
    "https://www.figma.com/community/file/123",
  );
});

test("builds an embed source without booting anything", async () => {
  await withDom(() => {
    const src = new URL(buildFigmaEmbedSrc(FIGMA));
    assert.equal(src.origin, "https://www.figma.com");
    assert.equal(src.pathname, "/embed");
    assert.equal(src.searchParams.get("url"), FIGMA);
    assert.equal(src.searchParams.get("embed_origin"), "https://app.hypertask.ai");
  });
});

test("turns stored figma iframes into inert card placeholders", () => {
  const html = `<p>Design</p><iframe src="https://www.figma.com/embed?url=${encodeURIComponent(FIGMA)}"></iframe><iframe src="https://www.youtube.com/embed/x"></iframe><img src="https://www.figma.com/p.png">`;
  const replaced = replaceFigmaEmbedsWithPlaceholders(html);

  assert.doesNotMatch(replaced, /<iframe[^>]*figma\.com/);
  assert.match(replaced, /<div data-figma-card-url="https:\/\/www\.figma\.com\/design\//);
  assert.match(replaced, /<iframe src="https:\/\/www\.youtube\.com\/embed\/x">/);
  assert.equal(
    replaceFigmaEmbedsWithPlaceholders("<p>no embeds here</p>"),
    "<p>no embeds here</p>",
  );
});

test("decodes escaped iframe attributes before reading the figma url", () => {
  const embedSrc = `https://www.figma.com/embed?embed_host=hypertask&amp;url=${encodeURIComponent(FIGMA)}`;
  const html = `<p>Design</p><iframe src="${embedSrc}"></iframe>`;
  const replaced = replaceFigmaEmbedsWithPlaceholders(html);

  assert.doesNotMatch(replaced, /<iframe/);
  assert.equal(
    replaced,
    `<p>Design</p><div data-figma-card-url="${FIGMA.replace(/&/g, "&amp;")}"></div>`,
  );
});

test("caches resolved previews and deduplicates only in-flight requests", async () => {
  activeAccountId = 11;
  const url = `https://www.figma.com/design/${KEY}/Cached?node-id=1-2`;
  let fetchCalls = 0;
  const pending = [];

  await withDom(async () => {
    global.fetch = async (input, init) => {
      assert.equal(init, undefined, "browser http cache must stay enabled");
      fetchCalls += 1;
      return new Promise((resolve) => pending.push(resolve));
    };

    const scope = { accountId: 11, connectionVersion: "v1" };
    const first = loadFigmaPreview(url, scope);
    const duplicate = loadFigmaPreview(`${url}&t=tracking`, scope);
    assert.equal(first, duplicate);
    assert.equal(fetchCalls, 1);

    pending.shift()(Response.json({ title: "Cached" }));
    assert.deepEqual(await first, { title: "Cached" });

    assert.deepEqual(await loadFigmaPreview(url, scope), { title: "Cached" });
    assert.equal(fetchCalls, 1, "resolved previews are served from memory");

    const otherConnection = loadFigmaPreview(url, {
      accountId: 11,
      connectionVersion: "v2",
    });
    assert.equal(fetchCalls, 2);
    pending.shift()(Response.json({ title: "Reconnected" }));
    assert.deepEqual(await otherConnection, { title: "Reconnected" });

    const raced = loadFigmaPreview(url, { accountId: 11, connectionVersion: "v3" }, () => ({
      accountId: 11,
      connectionVersion: "v4",
    }));
    pending.shift()(Response.json({ title: "Stale" }));
    await assert.rejects(raced, /Figma authorization changed/);
  });
});

class FakeIntersectionObserver {
  static instances = [];

  constructor(callback, options) {
    this.callback = callback;
    this.options = options;
    this.targets = [];
    this.disconnected = false;
    FakeIntersectionObserver.instances.push(this);
  }

  observe(target) {
    this.targets.push(target);
  }

  disconnect() {
    this.disconnected = true;
    this.targets = [];
  }

  trigger(isIntersecting) {
    this.callback(this.targets.map((target) => ({ isIntersecting, target })));
  }
}

test("paints the compact card header before any network request", async () => {
  activeAccountId = 12;
  FakeIntersectionObserver.instances = [];

  await withDom(async () => {
    global.IntersectionObserver = FakeIntersectionObserver;
    document.cookie = `${FIGMA_CONNECTION_VERSION_COOKIE}=card-one; Path=/`;
    let fetchCalls = 0;
    global.fetch = async () => {
      fetchCalls += 1;
      return Response.json({ title: "Checkout flow" });
    };

    const card = createFigmaCardElement({ figmaUrl: FIGMA });
    document.body.append(card);

    assert.equal(card.querySelector("iframe"), null);
    assert.match(card.textContent, /Checkout flow/);
    assert.match(card.textContent, /Figma/);
    assert.match(card.textContent, /Open in Figma/);
    assert.match(card.textContent, /Live preview/);
    const open = card.querySelector('a[href="' + FIGMA + '"]');
    assert.equal(open.target, "_blank");
    assert.equal(open.rel, "noopener noreferrer");
    assert.ok(card.querySelector("[data-figma-embed-preview]"));
    assert.equal(card.querySelector("[data-figma-card-connect]").hidden, true);
    assert.equal(card.querySelector("a")?.textContent, "Open in Figma");

    const observer = FakeIntersectionObserver.instances[0];
    assert.equal(observer.options.rootMargin, "200px");
    assert.equal(fetchCalls, 0, "off-screen cards must not fetch");
    assert.equal(card.querySelector("[data-figma-card-loading]"), null);

    observer.trigger(false);
    assert.equal(fetchCalls, 0);

    observer.trigger(true);
    await flush();
    assert.equal(fetchCalls, 1);
    assert.equal(observer.disconnected, true);
    assert.equal(card.querySelector("[data-figma-card-body]").hidden, true);

    card.destroy();
  });
});

test("loads the live iframe only after a click and keeps a compact fallback", async () => {
  activeAccountId = 13;
  FakeIntersectionObserver.instances = [];

  await withDom(async () => {
    global.IntersectionObserver = FakeIntersectionObserver;
    document.cookie = `${FIGMA_CONNECTION_VERSION_COOKIE}=card-two; Path=/`;
    global.fetch = async () =>
      Response.json({
        title: "Real file title",
        canConnectFigma: true,
        previewUnavailable: true,
      });

    const card = createFigmaCardElement({ figmaUrl: FIGMA });
    document.body.append(card);
    FakeIntersectionObserver.instances[0].trigger(true);
    await flush();

    assert.equal(card.querySelector("iframe"), null);
    assert.equal(card.querySelector("[data-figma-card-body]").hidden, true);
    assert.equal(card.querySelector("[data-figma-card-body]").childElementCount, 0);
    assert.match(card.textContent, /Real file title/);
    const connect = card.querySelector("[data-figma-card-connect]");
    assert.ok(connect);
    assert.equal(connect.hidden, false);
    assert.equal(connect.textContent, "Connect Figma");
    assert.equal(new URL(connect.href).pathname, "/api/figma/oauth/start");
    assert.equal(
      new URL(connect.href).searchParams.get("returnTo"),
      "/detail/project-15/6690",
    );

    card.querySelector("[data-figma-embed-preview]").click();
    const iframe = card.querySelector("iframe");
    assert.ok(iframe);
    assert.equal(
      new URL(iframe.src).searchParams.get("url"),
      FIGMA,
    );
    assert.equal(iframe.getAttribute("allowfullscreen"), "true");
    assert.equal(card.querySelector("[data-figma-embed-preview]").textContent, "Hide preview");

    card.destroy();
  });
});

test("renders at most two low priority preview images", async () => {
  activeAccountId = 14;
  FakeIntersectionObserver.instances = [];

  await withDom(async () => {
    global.IntersectionObserver = FakeIntersectionObserver;
    document.cookie = `${FIGMA_CONNECTION_VERSION_COOKIE}=card-three; Path=/`;
    global.fetch = async () =>
      Response.json({
        title: "Checkout flow",
        previewImages: Array.from({ length: 4 }, (_, index) => ({
          name: `Frame ${index + 1}`,
          url: `https://s3-alpha.figma.com/frame-${index + 1}.jpg`,
        })),
      });

    const card = createFigmaCardElement({ figmaUrl: FIGMA });
    document.body.append(card);
    FakeIntersectionObserver.instances[0].trigger(true);
    await flush();

    const images = card.querySelectorAll("img");
    assert.equal(images.length, 2);
    assert.equal(images[0].getAttribute("loading"), "lazy");
    assert.equal(images[0].getAttribute("decoding"), "async");
    assert.equal(images[0].getAttribute("fetchpriority"), "low");
    assert.equal(images[0].alt, "Frame 1");
    assert.equal(card.querySelector("[data-figma-card-body]").hidden, false);

    const frame = card.querySelector("[data-figma-card-frame]");
    assert.equal(frame.getAttribute("aria-label"), "Open Figma preview fullscreen");
    frame.click();

    const dialog = document.querySelector("[data-figma-fullscreen]");
    assert.ok(dialog);
    assert.equal(dialog.querySelectorAll("iframe").length, 0);
    assert.equal(document.querySelectorAll("iframe").length, 0);
    assert.equal(card.querySelector("iframe"), null);
    dialog.querySelector("[data-figma-fullscreen-close]").click();
    assert.equal(document.querySelector("[data-figma-fullscreen]"), null);

    card.destroy();
  });
});

test("renders presigned S3 preview images from Figma", async () => {
  activeAccountId = 17;
  FakeIntersectionObserver.instances = [];

  await withDom(async () => {
    global.IntersectionObserver = FakeIntersectionObserver;
    document.cookie = `${FIGMA_CONNECTION_VERSION_COOKIE}=card-signed; Path=/`;
    global.fetch = async () =>
      Response.json({
        title: "Pricing Test",
        previewImages: [
          {
            name: "Frame 1",
            url: "https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/frame-1.jpg",
          },
        ],
      });

    const card = createFigmaCardElement({ figmaUrl: FIGMA });
    document.body.append(card);
    FakeIntersectionObserver.instances[0].trigger(true);
    await flush();

    const image = card.querySelector("[data-figma-card-body] img");
    assert.ok(image);
    assert.equal(
      image.src,
      "https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/frame-1.jpg",
    );
    assert.equal(image.getAttribute("loading"), "lazy");
    assert.equal(image.getAttribute("fetchpriority"), "low");
    assert.equal(image.alt, "Frame 1");

    card.destroy();
  });
});

test("falls back to the thumbnail and hydrates placeholders in place", async () => {
  activeAccountId = 15;
  FakeIntersectionObserver.instances = [];

  await withDom(async () => {
    global.IntersectionObserver = FakeIntersectionObserver;
    document.cookie = `${FIGMA_CONNECTION_VERSION_COOKIE}=card-four; Path=/`;
    global.fetch = async () =>
      Response.json({ title: "Cover", thumbnailUrl: "https://s3-alpha.figma.com/cover.jpg" });

    const host = document.createElement("div");
    host.innerHTML = `<div data-figma-card-url="${FIGMA}"></div><div data-figma-card-url=""></div>`;
    document.body.append(host);

    const cleanup = hydrateFigmaCards(host);
    const card = host.querySelector("[data-figma-embed-card]");
    assert.ok(card);
    assert.equal(host.querySelectorAll("[data-figma-card-url]").length, 0);

    FakeIntersectionObserver.instances[0].trigger(true);
    await flush();
    const image = card.querySelector("img");
    assert.equal(image.src, "https://s3-alpha.figma.com/cover.jpg");
    assert.equal(image.getAttribute("fetchpriority"), "low");

    cleanup();
    card.destroy();
  });
});

test("rejects untrusted placeholder urls before they can become links", async () => {
  activeAccountId = 18;
  FakeIntersectionObserver.instances = [];

  await withDom(async () => {
    global.IntersectionObserver = FakeIntersectionObserver;
    let fetchCalls = 0;
    global.fetch = async () => {
      fetchCalls += 1;
      return Response.json({ title: "Hijacked" });
    };

    const host = document.createElement("div");
    host.innerHTML = `<div data-figma-card-url="javascript:alert(1)"></div><div data-figma-card-url="https://figma.com.evil.example/design/${KEY}/Evil"></div><div data-figma-card-url="${FIGMA}"></div>`;
    document.body.append(host);

    const cleanup = hydrateFigmaCards(host);

    assert.equal(host.querySelectorAll("[data-figma-embed-card]").length, 1);
    assert.equal(host.querySelectorAll("[data-figma-card-url]").length, 0);
    assert.equal(host.querySelector('a[href^="javascript:"]'), null);
    assert.doesNotMatch(host.innerHTML, /javascript:/);
    assert.equal(fetchCalls, 0, "rejected placeholders never fetch a preview");

    cleanup();
  });
});

test("node views use the shared card and never boot an iframe on load", async () => {
  activeAccountId = 16;

  await withDom(async () => {
    delete global.IntersectionObserver;
    global.fetch = async () => Response.json({ title: "Card title" });
    const src = buildFigmaEmbedSrc(FIGMA);
    const view = Figma.config.addNodeView.call(Figma)({
      node: { type: Figma, attrs: { src } },
      HTMLAttributes: { src, width: "95%", height: "500" },
    });

    assert.equal(view.dom.querySelector("iframe"), null);
    assert.ok(view.dom.querySelector("[data-figma-embed-card]"));
    assert.match(view.dom.textContent, /Checkout flow/);
    await flush();
    assert.match(view.dom.textContent, /Card title/);

    const updated = view.update({
      type: Figma,
      attrs: { src: buildFigmaEmbedSrc(`https://www.figma.com/design/${KEY}/Other`) },
    });
    assert.equal(updated, true);
    assert.match(view.dom.textContent, /Other/);
    assert.equal(view.dom.querySelectorAll("[data-figma-embed-card]").length, 1);

    const inner = view.dom.querySelector("[data-figma-embed-preview]");
    assert.equal(view.stopEvent({ target: inner }), true);
    assert.equal(view.stopEvent({ target: document.body }), false);

    view.destroy();
  });
});
