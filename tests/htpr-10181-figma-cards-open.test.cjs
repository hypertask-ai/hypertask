const test = require("node:test"), assert = require("node:assert/strict"), React = require("react"), { JSDOM } = require("jsdom"), { createRoot } = require("react-dom/client");
const { loadModule } = require("./helpers/loadModule.cjs"), { stubFlags } = require("./helpers/flags.cjs");
const FLAG = "htpr-10181-figma-cards-open", KEY = "abcdefghijklmnopqrstuv", FIGMA = `https://www.figma.com/design/${KEY}/Checkout-flow?node-id=12-34&t=abc`, FRAMES = [{ name: "Frame 1", url: "https://s3-alpha.figma.com/frame-1.jpg" }];
const stubs = () => ({ "@/lib/auth/accounts": { getActiveAccountId: () => 6 } });
const loadFigma = () => loadModule("src/components/RTE/Extensions/FigmaTiptap/figmaCardElement.ts", stubs()), loadFigmaCardLib = () => loadModule("src/lib/figma/figmaCard.ts", stubs()), flush = () => new Promise((resolve) => setImmediate(resolve));
class FakeObserver {
  static instances = []; constructor(callback) { this.callback = callback; this.targets = []; FakeObserver.instances.push(this); }
  observe(target) { this.targets.push(target); } disconnect() { this.targets = []; } trigger(isIntersecting) { this.callback(this.targets.map((target) => ({ isIntersecting, target }))); }
}
const withGlobals = async (values, run) => { const previous = Object.fromEntries(Object.keys(values).map((key) => [key, global[key]])); Object.assign(global, values); try { return await run(); } finally { for (const key of Object.keys(previous)) previous[key] === undefined ? delete global[key] : (global[key] = previous[key]); } };
const withDom = async (extra, run) => { const dom = new JSDOM("<!doctype html><body></body>", { url: "https://app.hypertask.ai/detail/project-15/10181" }); try { return await withGlobals({ window: dom.window, document: dom.window.document, ...extra }, () => run(dom)); } finally { dom.window.close(); } };
const assertSafeLink = (link, href = FIGMA) => { assert.ok(link, "link exists"); assert.deepEqual([link.tagName, link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel")], ["A", href, "_blank", "noopener noreferrer"]); };
test("the figma cards open flag is a registered OWNER_AND_QA feature", async () => {
  const d = loadModule("src/lib/flags/definitions/htpr-10181-figma-cards-open.ts", stubs()).default; assert.deepEqual([d.key, d.kind, d.defaultMode, d.shippedOn], [FLAG, "feature", "OWNER_AND_QA", "2026-12-15"]);
  for (const value of [true, false]) assert.equal(await stubFlags({ [FLAG]: value }).isFeatureEnabled(FLAG, 985), value); });
test("flag on links card header, title, preview image and Open in Figma; flag off keeps controls", async () => {
  FakeObserver.instances = []; const fetch = async () => Response.json({ title: "Checkout flow", previewImages: FRAMES });
  await withDom({ IntersectionObserver: FakeObserver, fetch }, async () => {
    const { createFigmaCardElement } = loadFigma(), linked = createFigmaCardElement({ figmaUrl: FIGMA, openFileLinks: true }), plain = createFigmaCardElement({ figmaUrl: FIGMA });
    document.body.append(linked, plain);
    const header = linked.querySelector("[data-figma-card-header]"), headerLink = linked.querySelector("[data-figma-card-header-link]"), linkedTitle = linked.querySelector("[data-figma-card-title]"), plainTitle = plain.querySelector("[data-figma-card-title]");
    assert.ok(header && header.contains(headerLink)); assertSafeLink(headerLink); assert.equal(linkedTitle.textContent, "Checkout flow"); assert.equal(linkedTitle.closest("a"), headerLink);
    assert.equal(plainTitle.textContent, "Checkout flow"); assert.equal(plainTitle.closest("a"), null); assert.equal(plain.querySelector("[data-figma-card-header-link]"), null);
    const open = plain.querySelector("a"); assertSafeLink(open); assert.equal(open.textContent, "Open in Figma");
    assertSafeLink([...linked.querySelectorAll("a")].find((link) => link.textContent === "Open in Figma"));
    FakeObserver.instances.forEach((observer) => observer.trigger(true)); await flush();
    const linkedFrame = linked.querySelector("[data-figma-card-frame]"), plainFrame = plain.querySelector("[data-figma-card-frame]");
    assertSafeLink(linkedFrame); assert.ok(linkedFrame.querySelector("img")?.closest("a") === linkedFrame); assert.equal(linked.querySelector("[data-figma-fullscreen]"), null);
    assert.equal(plainFrame.tagName, "BUTTON"); assert.equal(plainFrame.getAttribute("aria-label"), "Open Figma preview fullscreen"); assert.equal(plainFrame.querySelector("img").closest("a"), null);
    plainFrame.click(); assert.ok(document.querySelector("[data-figma-fullscreen]")); linked.destroy(); plain.destroy();
  });
});
test("unsafe figma URLs never become card links", async () => {
  FakeObserver.instances = []; let fetchCalls = 0; const fetch = async () => { fetchCalls += 1; return Response.json({ title: "Hijacked", previewImages: FRAMES }); };
  await withDom({ IntersectionObserver: FakeObserver, fetch }, async () => {
    const { createFigmaCardElement, hydrateFigmaCards } = loadFigma();
    for (const unsafe of ["javascript:alert(1)", "http://www.figma.com/design/abc", "https://figma.com.evil.example/design/abc", "https://example.com/design/abc"]) {
      const card = createFigmaCardElement({ figmaUrl: unsafe, openFileLinks: true }); assert.equal(card.querySelector("[data-figma-card-header-link]"), null, unsafe);
      assert.equal(card.querySelector('a[href^="javascript:"]'), null, unsafe); assert.equal(card.querySelectorAll("a[href]").length, 0, unsafe); card.destroy(); }
    const host = Object.assign(document.createElement("div"), { innerHTML: `<div data-figma-card-url="javascript:alert(1)"></div><div data-figma-card-url="https://figma.com.evil.example/design/${KEY}/Evil"></div><div data-figma-card-url="${FIGMA}"></div>` });
    document.body.append(host); const cleanup = hydrateFigmaCards(host, { openFileLinks: true }), card = host.querySelector("[data-figma-embed-card]");
    assert.ok(card && host.querySelectorAll("[data-figma-card-url]").length === 0);
    assert.equal(host.querySelector('a[href^="javascript:"]'), null); assertSafeLink(host.querySelector("[data-figma-card-header-link]")); assert.equal(fetchCalls, 0); cleanup();
  });
});
test("standalone Figma links replace only safe single-anchor blocks", () => {
  const { replaceStandaloneFigmaFileLinksWithPlaceholders: replace } = loadFigmaCardLib(), safe = replace(`<p><a href="${FIGMA}" target="_blank" rel="noopener noreferrer">Design</a></p>`);
  assert.match(safe, /data-figma-card-url="https:\/\/www\.figma\.com\/design\//); assert.doesNotMatch(safe, /<a\b/);
  assert.match(replace(`<a href="${FIGMA}">${FIGMA}</a>`), /data-figma-card-url="https:\/\/www\.figma\.com\/design\//);
  for (const html of [
    '<p><a href="javascript:alert(1)">Design</a></p>', '<p><a href="https://example.com/design/abc">Design</a></p>', '<p><a href="https://figma.com.evil.example/design/abc">Design</a></p>',
    `<p>See <a href="${FIGMA}">the design</a> before building</p>`, `<p><a href="${FIGMA}">Design</a> then <a href="https://example.com/spec">spec</a></p>`, `<a href="${FIGMA}">Design</a> then <a href="https://example.com/spec">spec</a>`,
  ]) assert.equal(replace(html), html, html);
});
test("standalone Figma links in list items keep the li wrapper", () => { const url = `https://www.figma.com/design/${KEY}/Design`, out = loadFigmaCardLib().replaceStandaloneFigmaFileLinksWithPlaceholders(`<li><a href="${url}">Design</a></li><li>Implementation</li>`);
  assert.equal(out, `<li><div data-figma-card-url="${url}"></div></li><li>Implementation</li>`); });
test("hydrating cards restores placeholders on cleanup and re-hydrates with the new flag", async () => {
  await withDom({ IntersectionObserver: undefined, fetch: async () => Response.json({}) }, async () => {
    const { hydrateFigmaCards } = loadFigma(), host = document.createElement("div");
    host.innerHTML = `<div data-figma-card-url="${FIGMA}"></div>`; document.body.append(host);
    const cleanup = hydrateFigmaCards(host); assert.equal(host.querySelector("[data-figma-card-header-link]"), null);
    cleanup(); assert.equal(host.querySelector("[data-figma-embed-card]"), null); assert.equal(host.querySelectorAll("[data-figma-card-url]").length, 1);
    const again = hydrateFigmaCards(host, { openFileLinks: true }); assertSafeLink(host.querySelector("[data-figma-card-header-link]")); again();
  });
});
test("mounted figma node views rebuild when the flag changes and unsubscribe on destroy", async () => {
  await withDom({ IntersectionObserver: undefined, fetch: async () => Response.json({}) }, async () => {
    const { Figma } = loadModule("src/components/RTE/Extensions/FigmaTiptap/index.ts", stubs()), storage = { listeners: new Set() };
    let open = false; const context = { options: { openFileLinks: () => open, HTMLAttributes: {} }, storage };
    const view = Figma.config.addNodeView.call(context)({ node: { type: Figma, attrs: { src: `https://www.figma.com/embed?url=${encodeURIComponent(FIGMA)}` } }, HTMLAttributes: {} });
    assert.equal(view.dom.querySelector("[data-figma-card-header-link]"), null); assert.equal(storage.listeners.size, 1);
    open = true; storage.listeners.forEach((listener) => listener()); assertSafeLink(view.dom.querySelector("[data-figma-card-header-link]"));
    open = false; storage.listeners.forEach((listener) => listener()); assert.equal(view.dom.querySelector("[data-figma-card-header-link]"), null);
    view.destroy(); assert.equal(storage.listeners.size, 0);
  });
});
const componentStubs = () => ({ ...stubs(), "next/dynamic": { __esModule: true, default: () => () => null }, "next/navigation": { useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams() },
  "@/styles/tiptap.module.scss": { __esModule: true, default: {} }, "@/styles/FileDragAndDrop.module.scss": { __esModule: true, default: {} }, "@/lib/state": { useRecoilState: () => [{ id: 3411 }, () => {}] }, "@/store": { currentUserAtom: {} },
  "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) }, "@/utils/undoActions/helperFuncs": { cn: (...values) => values.filter(Boolean).join(" ") }, "@/hooks/General/useGifPlayback": { useGifPlayback: () => ({ control: null }) },
  "@/lib/configs/taskDetail.config": { taskDetailSpacing: { mobile: { descriptionContainer: "" } } }, "@/lib/taskDetailInboxFlow": { isInternalTaskDetailHref: () => false, preserveInboxFlowOnTaskHref: (href) => href, shouldFollowLinkNatively: () => false },
  "../ContextMenu": { HighlightMenu: () => null }, "../ContextMenu/QuoteButton": { __esModule: true, default: () => null }, "./CommentTldr": { __esModule: true, default: () => null }, "../CommentContainer/InnerHTMLComment": { generateAttachmentFromImgEl: () => ({}) } });
const mountWithFlag = async (enabled, loadPath, element, inspect) => {
  const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', { url: "https://app.hypertask.ai/detail/project-15/10181" }), root = createRoot(dom.window.document.getElementById("root"));
  let value = enabled; const listeners = new Set(), setFlag = (next) => { value = next; listeners.forEach((listener) => listener()); };
  const useFlag = { useFlag: (key) => key === FLAG && React.useSyncExternalStore((listener) => (listeners.add(listener), () => listeners.delete(listener)), () => value) };
  const globals = { window: dom.window, document: dom.window.document, IntersectionObserver: undefined, IS_REACT_ACT_ENVIRONMENT: true, fetch: async () => Response.json({ title: "Checkout flow", previewImages: FRAMES }) };
  try { return await withGlobals(globals, async () => { try { await React.act(async () => root.render(element(loadModule(loadPath, { ...componentStubs(), "@/hooks/useFlag": useFlag })))); await React.act(async () => { await flush(); }); return await inspect(document.getElementById("root"), setFlag); } finally { await React.act(async () => root.unmount()); } }); } finally { dom.window.close(); }
};
const standalone = `<p><a href="${FIGMA}" target="_blank" rel="noopener noreferrer">Design</a></p>`, embed = `<p>Design</p><iframe src="https://www.figma.com/embed?url=${encodeURIComponent(FIGMA)}"></iframe>`, content = `${standalone}${embed}`, base = "src/components/PageComponents/TaskDetail/CommentAndDescription/";
const commentPath = `${base}CommentContainer/InnerHTMLComment.tsx`, descriptionPath = `${base}DescriptionContainer/InnerHtmlDescription.tsx`, shellPath = `${base}DescriptionContainer/StaticDescriptionShell.tsx`;
const comment = (text) => (m) => React.createElement(m.default, { commentText: text, id: "comment-test", allowQuote: false }), description = (text) => (m) => React.createElement(m.default, { descriptionText: text, id: "description-test", attachmentsFromProps: [] });
test("mounted comments and descriptions link Figma cards when flag is on", async () => {
  await mountWithFlag(true, commentPath, comment(content), (container) => {
    const cards = container.querySelectorAll("[data-figma-embed-card]"); assert.equal(cards.length, 2);
    for (const card of cards) { assertSafeLink(card.querySelector("[data-figma-card-header-link]")); assertSafeLink(card.querySelector("[data-figma-card-frame]")); }
  });
  for (const path of [descriptionPath, shellPath]) await mountWithFlag(true, path, path === descriptionPath ? description(content) : (m) => React.createElement(m.StaticDescriptionBody, { html: content, isMbl: false }), (container) => {
    const cards = container.querySelectorAll("[data-figma-embed-card]"); assert.equal(cards.length, 2, path);
    for (const card of cards) assertSafeLink(card.querySelector("[data-figma-card-header-link]"));
  });
});
test("mounted comments and descriptions keep raw cards and plain links when flag is off", async () => {
  await mountWithFlag(false, commentPath, comment(content), (container) => {
    const cards = container.querySelectorAll("[data-figma-embed-card]"); assert.equal(cards.length, 1);
    assert.equal(cards[0].querySelector("[data-figma-card-header-link]"), null); assert.equal(cards[0].querySelector("[data-figma-card-frame]").tagName, "BUTTON");
    assert.equal(container.querySelector(`p a[href="${FIGMA}"]`)?.textContent, "Design");
  });
  await mountWithFlag(false, descriptionPath, description(content), (container) => {
    assert.equal(container.querySelectorAll("[data-figma-embed-card]").length, 0); assert.ok(container.querySelector("iframe[src*='figma.com']"));
    assert.equal(container.querySelector(`a[href="${FIGMA}"]`)?.textContent, "Design");
  });
});
test("mounted comment cards refresh when the flag arrives", async () => {
  await mountWithFlag(false, commentPath, comment(embed), async (container, setFlag) => {
    assert.equal(container.querySelector("[data-figma-embed-card]").querySelector("[data-figma-card-header-link]"), null);
    await React.act(async () => setFlag(true)); await React.act(async () => { await flush(); });
    assert.equal(container.querySelectorAll("[data-figma-embed-card]").length, 1); assertSafeLink(container.querySelector("[data-figma-card-header-link]")); });
});
