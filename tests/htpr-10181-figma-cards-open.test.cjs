const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { JSDOM } = require("jsdom");

const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const FLAG = "htpr-10181-figma-cards-open";
const KEY = "abcdefghijklmnopqrstuv";
const FIGMA = `https://www.figma.com/design/${KEY}/Checkout-flow?node-id=12-34&t=abc`;
const FRAMES = [
  { name: "Frame 1", url: "https://s3-alpha.figma.com/frame-1.jpg" },
];

const baseStubs = () => ({
  "@/lib/auth/accounts": {
    getActiveAccountId: () => 6,
  },
});

const loadFigma = () =>
  loadModule(
    "src/components/RTE/Extensions/FigmaTiptap/figmaCardElement.ts",
    baseStubs(),
  );
const loadFigmaCardLib = () => loadModule("src/lib/figma/figmaCard.ts", baseStubs());

const withDom = async (run) => {
  const dom = new JSDOM("<!doctype html><body></body>", {
    url: "https://app.hypertask.ai/detail/project-15/10181",
  });
  const originals = {
    document: global.document,
    window: global.window,
    fetch: global.fetch,
    IntersectionObserver: global.IntersectionObserver,
  };
  global.document = dom.window.document;
  global.window = dom.window;
  try {
    return await run(dom);
  } finally {
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete global[key];
      else global[key] = value;
    }
    dom.window.close();
  }
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

class FakeIntersectionObserver {
  static instances = [];

  constructor(callback, options) {
    this.callback = callback;
    this.options = options;
    this.targets = [];
    FakeIntersectionObserver.instances.push(this);
  }

  observe(target) {
    this.targets.push(target);
  }

  disconnect() {
    this.targets = [];
  }

  trigger(isIntersecting) {
    this.callback(this.targets.map((target) => ({ isIntersecting, target })));
  }
}

const assertSafeLink = (link, href = FIGMA) => {
  assert.ok(link, "link exists");
  assert.equal(link.tagName, "A");
  assert.equal(link.getAttribute("href"), href);
  assert.equal(link.getAttribute("target"), "_blank");
  assert.equal(link.getAttribute("rel"), "noopener noreferrer");
};

test("the figma cards open flag is a registered OWNER_AND_QA feature", async () => {
  const definition = loadModule(
    "src/lib/flags/definitions/htpr-10181-figma-cards-open.ts",
    baseStubs(),
  ).default;
  assert.equal(definition.key, FLAG);
  assert.equal(definition.kind, "feature");
  assert.equal(definition.defaultMode, "OWNER_AND_QA");
  assert.equal(definition.shippedOn, "2026-12-15");

  const enabled = stubFlags({ [FLAG]: true });
  const disabled = stubFlags({ [FLAG]: false });
  assert.equal(await enabled.isFeatureEnabled(FLAG, 985), true);
  assert.equal(await disabled.isFeatureEnabled(FLAG, 985), false);
});

test("flag on links the card header, title, preview image and Open in Figma to the file", async () => {
  const { createFigmaCardElement } = loadFigma();
  FakeIntersectionObserver.instances = [];

  await withDom(async () => {
    global.IntersectionObserver = FakeIntersectionObserver;
    global.fetch = async () => Response.json({ title: "Checkout flow", previewImages: FRAMES });

    const card = createFigmaCardElement({ figmaUrl: FIGMA, openFileLinks: true });
    document.body.append(card);

    const header = card.querySelector("[data-figma-card-header]");
    assert.ok(header);
    const headerLink = card.querySelector("[data-figma-card-header-link]");
    assertSafeLink(headerLink);
    assert.ok(header.contains(headerLink));

    const title = card.querySelector("[data-figma-card-title]");
    assert.equal(title.textContent, "Checkout flow");
    assert.equal(title.closest("a"), headerLink);

    const open = [...card.querySelectorAll("a")].find(
      (link) => link.textContent === "Open in Figma",
    );
    assertSafeLink(open);

    FakeIntersectionObserver.instances[0].trigger(true);
    await flush();

    const frame = card.querySelector("[data-figma-card-frame]");
    assertSafeLink(frame);
    const image = frame.querySelector("img");
    assert.ok(image);
    assert.equal(image.closest("a"), frame);
    assert.equal(card.querySelector("[data-figma-fullscreen]"), null);

    card.destroy();
  });
});

test("flag off keeps the current card controls and non-link preview image", async () => {
  const { createFigmaCardElement } = loadFigma();
  FakeIntersectionObserver.instances = [];

  await withDom(async () => {
    global.IntersectionObserver = FakeIntersectionObserver;
    global.fetch = async () => Response.json({ title: "Checkout flow", previewImages: FRAMES });

    const card = createFigmaCardElement({ figmaUrl: FIGMA });
    document.body.append(card);

    const title = card.querySelector("[data-figma-card-title]");
    assert.equal(title.textContent, "Checkout flow");
    assert.equal(title.closest("a"), null);
    assert.equal(card.querySelector("[data-figma-card-header-link]"), null);

    const open = card.querySelector("a");
    assertSafeLink(open);
    assert.equal(open.textContent, "Open in Figma");

    FakeIntersectionObserver.instances[0].trigger(true);
    await flush();

    const frame = card.querySelector("[data-figma-card-frame]");
    assert.equal(frame.tagName, "BUTTON");
    assert.equal(frame.getAttribute("aria-label"), "Open Figma preview fullscreen");
    assert.equal(frame.querySelector("img").closest("a"), null);

    frame.click();
    assert.ok(document.querySelector("[data-figma-fullscreen]"));

    card.destroy();
  });
});

test("unsafe figma URLs never become card links", async () => {
  const { createFigmaCardElement, hydrateFigmaCards } = loadFigma();
  FakeIntersectionObserver.instances = [];

  await withDom(async () => {
    global.IntersectionObserver = FakeIntersectionObserver;
    let fetchCalls = 0;
    global.fetch = async () => {
      fetchCalls += 1;
      return Response.json({ title: "Hijacked", previewImages: FRAMES });
    };

    for (const unsafe of [
      "javascript:alert(1)",
      "http://www.figma.com/design/abc",
      "https://figma.com.evil.example/design/abc",
      "https://example.com/design/abc",
    ]) {
      const card = createFigmaCardElement({ figmaUrl: unsafe, openFileLinks: true });
      assert.equal(card.querySelector("[data-figma-card-header-link]"), null, unsafe);
      assert.equal(card.querySelector('a[href^="javascript:"]'), null, unsafe);
      assert.equal(card.querySelectorAll("a[href]").length, 0, unsafe);
      card.destroy();
    }

    const host = document.createElement("div");
    host.innerHTML = `<div data-figma-card-url="javascript:alert(1)"></div><div data-figma-card-url="https://figma.com.evil.example/design/${KEY}/Evil"></div><div data-figma-card-url="${FIGMA}"></div>`;
    document.body.append(host);
    const cleanup = hydrateFigmaCards(host, { openFileLinks: true });
    const card = host.querySelector("[data-figma-embed-card]");
    assert.ok(card);
    assert.equal(host.querySelectorAll("[data-figma-card-url]").length, 0);
    assert.equal(host.querySelector('a[href^="javascript:"]'), null);
    assertSafeLink(host.querySelector("[data-figma-card-header-link]"));
    assert.equal(fetchCalls, 0);
    cleanup();
  });
});

test("standalone Figma file links become card placeholders only for safe URLs", () => {
  const { replaceStandaloneFigmaFileLinksWithPlaceholders } = loadFigmaCardLib();
  const safe = replaceStandaloneFigmaFileLinksWithPlaceholders(
    `<p><a href="${FIGMA}" target="_blank" rel="noopener noreferrer">Design</a></p>`,
  );
  assert.match(safe, /data-figma-card-url="https:\/\/www\.figma\.com\/design\//);
  assert.doesNotMatch(safe, /<a\b/);

  const bare = replaceStandaloneFigmaFileLinksWithPlaceholders(
    `<a href="${FIGMA}">${FIGMA}</a>`,
  );
  assert.match(bare, /data-figma-card-url="https:\/\/www\.figma\.com\/design\//);

  for (const html of [
    '<p><a href="javascript:alert(1)">Design</a></p>',
    '<p><a href="https://example.com/design/abc">Design</a></p>',
    '<p><a href="https://figma.com.evil.example/design/abc">Design</a></p>',
    `<p>See <a href="${FIGMA}">the design</a> before building</p>`,
  ]) {
    const result = replaceStandaloneFigmaFileLinksWithPlaceholders(html);
    assert.doesNotMatch(result, /data-figma-card-url/, html);
  }

  const twoLinksInParagraph =
    `<p><a href="${FIGMA}">Design</a> then <a href="https://example.com/spec">spec</a></p>`;
  assert.equal(
    replaceStandaloneFigmaFileLinksWithPlaceholders(twoLinksInParagraph),
    twoLinksInParagraph,
  );
  const bareLinksWithProse =
    `<a href="${FIGMA}">Design</a> then <a href="https://example.com/spec">spec</a>`;
  assert.equal(
    replaceStandaloneFigmaFileLinksWithPlaceholders(bareLinksWithProse),
    bareLinksWithProse,
  );
});

const componentStubs = (enabled) => ({
  ...baseStubs(),
  "next/dynamic": { __esModule: true, default: () => () => null },
  "next/navigation": {
    useRouter: () => ({ push: () => {} }),
    useSearchParams: () => new URLSearchParams(),
  },
  "@/hooks/useFlag": { useFlag: (key) => key === FLAG && enabled },
  "@/styles/tiptap.module.scss": { __esModule: true, default: {} },
  "@/styles/FileDragAndDrop.module.scss": { __esModule: true, default: {} },
  "@/lib/state": { useRecoilState: () => [{ id: 3411 }, () => {}] },
  "@/store": { currentUserAtom: {} },
  "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
  "@/utils/undoActions/helperFuncs": { cn: (...values) => values.filter(Boolean).join(" ") },
  "@/hooks/General/useGifPlayback": { useGifPlayback: () => ({ control: null }) },
  "@/lib/configs/taskDetail.config": { taskDetailSpacing: { mobile: { descriptionContainer: "" } } },
  "@/lib/taskDetailInboxFlow": {
    isInternalTaskDetailHref: () => false,
    preserveInboxFlowOnTaskHref: (href) => href,
    shouldFollowLinkNatively: () => false,
  },
  "../ContextMenu": { HighlightMenu: () => null },
  "../ContextMenu/QuoteButton": { __esModule: true, default: () => null },
  "./CommentTldr": { __esModule: true, default: () => null },
  "../CommentContainer/InnerHTMLComment": {
    generateAttachmentFromImgEl: () => ({}),
  },
});

const mountWithFlag = async (enabled, loadComponent, element, inspect) => {
  const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', {
    url: "https://app.hypertask.ai/detail/project-15/10181",
  });
  const originals = {
    window: global.window,
    document: global.document,
    fetch: global.fetch,
    IntersectionObserver: global.IntersectionObserver,
    IS_REACT_ACT_ENVIRONMENT: global.IS_REACT_ACT_ENVIRONMENT,
  };
  global.window = dom.window;
  global.document = dom.window.document;
  delete global.IntersectionObserver;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  global.fetch = async () =>
    Response.json({ title: "Checkout flow", previewImages: FRAMES });

  const { createRoot } = require("react-dom/client");
  const root = createRoot(document.getElementById("root"));
  try {
    const Component = loadComponent(componentStubs(enabled));
    await React.act(async () => {
      root.render(element(Component));
    });
    await React.act(async () => {
      await flush();
    });
    return inspect(document.getElementById("root"));
  } finally {
    await React.act(async () => root.unmount());
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete global[key];
      else global[key] = value;
    }
    dom.window.close();
  }
};

const standaloneDescription =
  `<p><a href="${FIGMA}" target="_blank" rel="noopener noreferrer">Design</a></p>`;
const embedDescription = `<p>Design</p><iframe src="https://www.figma.com/embed?url=${encodeURIComponent(FIGMA)}"></iframe>`;

test("read-only comments hydrate standalone Figma links and embeds as clickable cards", async () => {
  await mountWithFlag(
    true,
    (stubs) =>
      loadModule(
        "src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/InnerHTMLComment.tsx",
        stubs,
      ).default,
    (Component) =>
      React.createElement(Component, {
        commentText: `${standaloneDescription}${embedDescription}`,
        id: "comment-test",
        allowQuote: false,
      }),
    (container) => {
      const cards = container.querySelectorAll("[data-figma-embed-card]");
      assert.equal(cards.length, 2);
      for (const card of cards) {
        assertSafeLink(card.querySelector("[data-figma-card-header-link]"));
        assertSafeLink(card.querySelector("[data-figma-card-frame]"));
      }
    },
  );
});

test("read-only ticket descriptions hydrate Figma cards and standalone links", async () => {
  for (const loadPath of [
    "src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/InnerHtmlDescription.tsx",
    "src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/StaticDescriptionShell.tsx",
  ]) {
    await mountWithFlag(
      true,
      (stubs) => loadModule(loadPath, stubs),
      (module) =>
        loadPath.endsWith("InnerHtmlDescription.tsx")
          ? React.createElement(module.default, {
              descriptionText: `${standaloneDescription}${embedDescription}`,
              id: "description-test",
              attachmentsFromProps: [],
            })
          : React.createElement(module.StaticDescriptionBody, {
              html: `${standaloneDescription}${embedDescription}`,
              isMbl: false,
            }),
      (container) => {
        const cards = container.querySelectorAll("[data-figma-embed-card]");
        assert.equal(cards.length, 2, loadPath);
        for (const card of cards) {
          assertSafeLink(card.querySelector("[data-figma-card-header-link]"));
        }
      },
    );
  }
});

test("flag off keeps existing comment hydration and leaves standalone links alone", async () => {
  await mountWithFlag(
    false,
    (stubs) =>
      loadModule(
        "src/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/InnerHTMLComment.tsx",
        stubs,
      ).default,
    (Component) =>
      React.createElement(Component, {
        commentText: `${standaloneDescription}${embedDescription}`,
        id: "comment-test",
        allowQuote: false,
      }),
    (container) => {
      const cards = container.querySelectorAll("[data-figma-embed-card]");
      assert.equal(cards.length, 1);
      assert.equal(cards[0].querySelector("[data-figma-card-header-link]"), null);
      assert.equal(cards[0].querySelector("[data-figma-card-frame]").tagName, "BUTTON");
      assert.equal(container.querySelector(`p a[href="${FIGMA}"]`)?.textContent, "Design");
    },
  );
});

test("flag off leaves read-only descriptions with raw embeds and plain links", async () => {
  await mountWithFlag(
    false,
    (stubs) =>
      loadModule(
        "src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/InnerHtmlDescription.tsx",
        stubs,
      ).default,
    (Component) =>
      React.createElement(Component, {
        descriptionText: `${standaloneDescription}${embedDescription}`,
        id: "description-test",
        attachmentsFromProps: [],
      }),
    (container) => {
      assert.equal(container.querySelectorAll("[data-figma-embed-card]").length, 0);
      assert.ok(container.querySelector("iframe[src*='figma.com']"));
      assert.equal(container.querySelector(`a[href="${FIGMA}"]`)?.textContent, "Design");
    },
  );
});
