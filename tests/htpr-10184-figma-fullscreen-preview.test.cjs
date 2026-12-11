const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

const { loadModule } = require("./helpers/loadModule.cjs");

let activeAccountId = 41;
const stubs = {
  "@/lib/auth/accounts": {
    getActiveAccountId: () => activeAccountId,
  },
};
const cache = new Map();
const load = (file) => loadModule(file, stubs, { cache });

const { buildFigmaEmbedSrc } = load("src/lib/figma/figmaCard.ts");
const { createFigmaCardElement } = load(
  "src/components/RTE/Extensions/FigmaTiptap/figmaCardElement.ts",
);
const { openFigmaFullscreenOverlay } = load(
  "src/components/RTE/Extensions/FigmaTiptap/figmaFullscreenOverlay.ts",
);
const { FIGMA_CONNECTION_VERSION_COOKIE } = load("src/lib/figma/paths.ts");

const KEY = "abcdefghijklmnopqrstuv";
const FIGMA = `https://www.figma.com/design/${KEY}/Checkout-flow?node-id=12-34&t=abc`;

const FRAMES = [
  { name: "Frame 1", url: "https://s3-alpha.figma.com/frame-1.jpg" },
  { name: "Frame 2", url: "https://s3-alpha.figma.com/frame-2.jpg" },
];

const withDom = async (run) => {
  const dom = new JSDOM("<!doctype html><body></body>", {
    url: "https://app.hypertask.ai/detail/project-15/10184",
  });
  const originals = { document: global.document, window: global.window };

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

let mounted = 0;

const mountCard = async (previewImages = FRAMES) => {
  FakeIntersectionObserver.instances = [];
  global.IntersectionObserver = FakeIntersectionObserver;
  mounted += 1;
  document.cookie = `${FIGMA_CONNECTION_VERSION_COOKIE}=fullscreen-${mounted}; Path=/`;
  global.fetch = async () => Response.json({ title: "Checkout flow", previewImages });

  const card = createFigmaCardElement({ figmaUrl: FIGMA });
  document.body.append(card);
  FakeIntersectionObserver.instances[0].trigger(true);
  await flush();
  return card;
};

const fullscreen = () => document.querySelector('[data-figma-fullscreen="true"]');

const press = (window, target, key) => {
  const event = new window.KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
};

test("clicking a preview image opens a full width static preview with no iframe", async () => {
  await withDom(async () => {
    const card = await mountCard();
    document.body.style.overflow = "auto";

    card.querySelectorAll("[data-figma-card-frame]")[1].click();

    const dialog = fullscreen();
    assert.ok(dialog, "the fullscreen dialog opens");
    assert.equal(dialog.getAttribute("role"), "dialog");
    assert.equal(dialog.getAttribute("aria-modal"), "true");
    assert.equal(dialog.getAttribute("aria-label"), "Checkout flow");
    assert.match(dialog.className, /fixed inset-0/);
    assert.match(dialog.className, /z-popup/);

    const image = dialog.querySelector("[data-figma-fullscreen-image]");
    assert.ok(image);
    assert.equal(image.src, FRAMES[1].url);
    assert.equal(image.alt, "Frame 2");
    assert.equal(image.hidden, false);
    assert.match(image.className, /h-full w-full object-contain/);
    assert.equal(document.querySelectorAll("iframe").length, 0);
    assert.equal(card.querySelector("iframe"), null);
    assert.equal(document.body.style.overflow, "hidden");

    assert.ok(dialog.querySelector("[data-figma-fullscreen-title]"));
    const open = dialog.querySelector("[data-figma-fullscreen-open]");
    assert.equal(open.href, FIGMA);
    assert.equal(open.target, "_blank");
    assert.equal(open.rel, "noopener noreferrer");

    card.destroy();
    document.body.style.overflow = "";
  });
});

test("the fullscreen live toggle swaps in the interactive iframe and back", async () => {
  await withDom(async () => {
    const card = await mountCard();
    card.querySelector("[data-figma-card-frame]").click();

    const dialog = fullscreen();
    const toggle = dialog.querySelector('[data-figma-fullscreen-live="true"]');
    assert.equal(toggle.textContent, "Live preview");
    assert.equal(toggle.getAttribute("aria-pressed"), "false");

    toggle.click();

    const iframe = dialog.querySelector("iframe");
    assert.ok(iframe);
    assert.equal(new URL(iframe.src).searchParams.get("url"), FIGMA);
    assert.equal(iframe.src, buildFigmaEmbedSrc(FIGMA));
    assert.equal(iframe.getAttribute("allowfullscreen"), "true");
    assert.equal(iframe.hidden, false);
    assert.equal(dialog.querySelector("[data-figma-fullscreen-image]").hidden, true);
    assert.equal(toggle.textContent, "Static preview");
    assert.equal(toggle.getAttribute("aria-pressed"), "true");

    toggle.click();

    assert.equal(iframe.hidden, true);
    assert.equal(dialog.querySelector("[data-figma-fullscreen-image]").hidden, false);
    assert.equal(toggle.textContent, "Live preview");
    assert.equal(toggle.getAttribute("aria-pressed"), "false");

    card.destroy();
  });
});

test("the inline live preview still toggles the inline iframe back to the gallery", async () => {
  await withDom(async () => {
    const card = await mountCard();
    const live = card.querySelector("[data-figma-embed-preview]");
    const body = card.querySelector("[data-figma-card-body]");

    live.click();

    const iframe = card.querySelector("iframe");
    assert.ok(iframe);
    assert.equal(new URL(iframe.src).searchParams.get("url"), FIGMA);
    assert.equal(body.hidden, false);
    assert.equal(live.textContent, "Hide preview");
    assert.equal(iframe.hidden, false);

    live.click();

    assert.equal(iframe.hidden, true);
    assert.equal(body.hidden, false);
    assert.equal(live.textContent, "Live preview");
    const images = card.querySelectorAll("[data-figma-card-frame] img");
    assert.equal(images.length, 2);
    assert.equal(images[0].src, FRAMES[0].url);
    assert.equal(document.querySelectorAll("iframe").length, 1);

    card.destroy();
  });
});

test("escape closes the fullscreen dialog without leaking the key press", async () => {
  await withDom(async (dom) => {
    const card = await mountCard();
    card.querySelector("[data-figma-card-frame]").click();
    assert.ok(fullscreen());

    let leaked = 0;
    const listener = () => {
      leaked += 1;
    };
    document.addEventListener("keydown", listener);

    const event = press(dom.window, document, "Escape");

    document.removeEventListener("keydown", listener);
    assert.equal(event.defaultPrevented, true);
    assert.equal(leaked, 0, "the ticket modal behind never sees the escape");
    assert.equal(fullscreen(), null);
    assert.equal(document.body.style.overflow, "");

    card.destroy();
  });
});

test("the backdrop and the close button both dismiss the fullscreen dialog", async () => {
  await withDom(async () => {
    const card = await mountCard();

    card.querySelector("[data-figma-card-frame]").click();
    fullscreen().querySelector("[data-figma-fullscreen-stage]").click();
    assert.equal(fullscreen(), null);

    card.querySelector("[data-figma-card-frame]").click();
    fullscreen().querySelector("[data-figma-fullscreen-close]").click();
    assert.equal(fullscreen(), null);

    card.destroy();
  });
});

test("destroying the card closes any open fullscreen dialog", async () => {
  await withDom(async () => {
    const card = await mountCard();
    card.querySelector("[data-figma-card-frame]").click();
    assert.ok(fullscreen());

    card.destroy();

    assert.equal(fullscreen(), null);
    assert.equal(document.body.style.overflow, "");
  });
});

test("prev, next and the arrow keys move through multi frame previews", async () => {
  await withDom(async (dom) => {
    const card = await mountCard();
    card.querySelectorAll("[data-figma-card-frame]")[0].click();

    const dialog = fullscreen();
    const image = () => dialog.querySelector("[data-figma-fullscreen-image]");
    const counter = () => dialog.querySelector("[data-figma-fullscreen-counter]");

    assert.equal(image().src, FRAMES[0].url);
    assert.equal(counter().textContent, "1 / 2");

    dialog.querySelector("[data-figma-fullscreen-next]").click();
    assert.equal(image().src, FRAMES[1].url);
    assert.equal(counter().textContent, "2 / 2");

    dialog.querySelector("[data-figma-fullscreen-prev]").click();
    assert.equal(image().src, FRAMES[0].url);
    assert.equal(counter().textContent, "1 / 2");

    press(dom.window, document, "ArrowRight");
    assert.equal(image().src, FRAMES[1].url);

    press(dom.window, document, "ArrowLeft");
    assert.equal(image().src, FRAMES[0].url);

    card.destroy();
  });
});

test("keyboard shortcuts stay isolated while the fullscreen dialog is open", async () => {
  await withDom(async (dom) => {
    const card = await mountCard();
    card.querySelector("[data-figma-card-frame]").click();
    assert.ok(fullscreen());

    const seen = [];
    const listener = (event) => {
      seen.push(event.key);
    };
    document.addEventListener("keydown", listener);

    const shiftArrow = new dom.window.KeyboardEvent("keydown", {
      key: "ArrowRight",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(shiftArrow);
    press(dom.window, document, "ArrowRight");
    press(dom.window, document, "ArrowLeft");
    press(dom.window, document, "e");

    assert.deepEqual(seen, [], "background task shortcuts never fire");
    assert.equal(shiftArrow.defaultPrevented, false, "modified arrows keep their own meaning");

    document.removeEventListener("keydown", listener);
    fullscreen().querySelector("[data-figma-fullscreen-close]").click();

    const after = [];
    const resumed = (event) => {
      after.push(event.key);
    };
    document.addEventListener("keydown", resumed);
    press(dom.window, document, "ArrowRight");
    document.removeEventListener("keydown", resumed);

    assert.deepEqual(after, ["ArrowRight"], "shortcuts resume once the dialog closes");

    card.destroy();
  });
});

test("live preview remounts an iframe after pending metadata collapses the card", async () => {
  await withDom(async () => {
    FakeIntersectionObserver.instances = [];
    global.IntersectionObserver = FakeIntersectionObserver;
    mounted += 1;
    document.cookie = `${FIGMA_CONNECTION_VERSION_COOKIE}=collapse-${mounted}; Path=/`;

    let resolveFetch;
    global.fetch = () =>
      new Promise((resolve) => {
        resolveFetch = resolve;
      });

    const card = createFigmaCardElement({ figmaUrl: FIGMA });
    document.body.append(card);
    FakeIntersectionObserver.instances[0].trigger(true);
    await flush();

    const live = card.querySelector("[data-figma-embed-preview]");
    live.click();
    assert.ok(card.querySelector("iframe"));
    assert.equal(live.textContent, "Hide preview");

    live.click();
    assert.equal(live.textContent, "Live preview");

    resolveFetch(Response.json({ previewUnavailable: true }));
    await flush();

    live.click();

    const iframe = card.querySelector("iframe");
    assert.ok(iframe, "a fresh iframe mounts on the second live click");
    assert.equal(iframe.hidden, false);
    assert.equal(live.textContent, "Hide preview");

    card.destroy();
  });
});

test("a single frame hides the paging controls and offset indices are clamped", async () => {
  await withDom(async () => {
    const card = await mountCard([FRAMES[0]]);
    card.querySelector("[data-figma-card-frame]").click();

    const dialog = fullscreen();
    assert.equal(dialog.querySelector("[data-figma-fullscreen-prev]").hidden, true);
    assert.equal(dialog.querySelector("[data-figma-fullscreen-next]").hidden, true);
    assert.equal(dialog.querySelector("[data-figma-fullscreen-counter]").hidden, true);

    card.destroy();

    const overlay = openFigmaFullscreenOverlay({
      title: "Figma design",
      cardUrl: FIGMA,
      images: [FRAMES[0]],
      initialIndex: 9,
      figmaMarkSvg: "<svg></svg>",
    });
    assert.equal(
      document.querySelector("[data-figma-fullscreen-image]").src,
      FRAMES[0].url,
    );
    assert.equal(document.querySelectorAll("iframe").length, 0);
    overlay.close();
    assert.equal(fullscreen(), null);
  });
});
