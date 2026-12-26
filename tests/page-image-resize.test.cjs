const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { Editor, NodeView } = require("@tiptap/core");
const { StarterKit } = require("@tiptap/starter-kit");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const jiti = require("jiti")(__filename, { alias: { "@": path.join(root, "src") } });
const source = "https://files.hypertask.app/picture.png";
const imagePosition = 1 + "Saved text".length;

const load = (relativePath, mocks = {}) => loadModule(relativePath, mocks);

const normalize = jiti(path.join(root, "src/utils/helperFunctions/normalizeImageSource.ts"));
const { ResizableMediaNodeView } = load("src/components/RTE/Extensions/resizableMedia/ResizableMediaNodeView.tsx", {
  "@tiptap/react": { NodeViewWrapper: ({ as, children, ...props }) => React.createElement(as, props, children) },
  "./styles.scss": {},
  "./resizableMediaMenuUtil": { resizableMediaActions: [] },
  "@/utils/helperFunctions/normalizeImageSource": normalize,
  "@/utils/helperFunctions/getFileTypeFromUrl": jiti(path.join(root, "src/utils/helperFunctions/getFileTypeFromUrl.ts")),
  "@/lib/media/browserRenderableImage": jiti(path.join(root, "src/lib/media/browserRenderableImage.ts")),
});
const { ResizableMedia } = load("src/components/RTE/Extensions/resizableMedia/resizableMedia.ts", {
  "./ResizableMediaNodeView": { ResizableMediaNodeView },
  "./mediaPasteDropPlugin": { getMediaPasteDropPlugin: () => { throw new Error("No upload plugin needed in an unmounted editor"); } },
  "@/utils/helperFunctions/normalizeImageSource": normalize,
});
const { renderPageContent } = load("src/utils/controllers/pages/pageService.ts", {
  "@/lib/prisma": { default: {} },
  "@/utils/controllers/projects/getAllIncludes": {},
  "@/utils/controllers/turbopuffer/turbopufferHelper": { convertToPlain: (html) => require("node-html-parser").parse(html).text },
  "@/utils/helperFunctions/markdownToHtml": {},
  "@/utils/helperFunctions/sanitizeRichHtml": jiti(path.join(root, "src/utils/helperFunctions/sanitizeRichHtml.ts")),
  "./htmlCanvas": {},
});

async function withMedia(context, html, run) {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const dom = new JSDOM('<div class="ProseMirror"><div id="root"></div></div>');
  const names = ["window", "document", "navigator", "HTMLElement", "Element", "Node", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  for (const name of names) Object.defineProperty(global, name, {
    configurable: true, writable: true, value: name === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[name],
  });
  Object.defineProperty(document.querySelector(".ProseMirror"), "clientWidth", { value: 800 });
  const editor = new Editor({ element: null, extensions: [StarterKit, ResizableMedia], content: html });
  const reactRoot = createRoot(document.getElementById("root"));
  const updates = [];
  const render = () => reactRoot.render(React.createElement(ResizableMediaNodeView, {
    node: editor.state.doc.nodeAt(imagePosition), editor, deleteNode: () => {},
    updateAttributes: (attrs) => NodeView.prototype.updateAttributes.call({
      editor, node: editor.state.doc.nodeAt(imagePosition), getPos: () => imagePosition,
    }, attrs),
  }));
  editor.on("update", ({ transaction }) => { updates.push(transaction); render(); });
  const loadImage = async () => React.act(async () => {
    const image = document.querySelector("img");
    Object.defineProperties(image, { naturalWidth: { value: 1200 }, naturalHeight: { value: 800 } });
    image.onload();
  });
  const event = async (target, type, clientX) => React.act(async () => {
    target.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, clientX }));
    context.mock.timers.runAll();
  });
  try {
    await React.act(async () => render());
    await run({ editor, updates, loadImage, event });
  } finally {
    await React.act(async () => reactRoot.unmount());
    editor.destroy();
    dom.window.close();
    context.mock.timers.reset();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  }
}

function imageHtml(width, height) {
  return `<p>Saved text<img src="${source}"${width ? ` width="${width}"` : ""}${height ? ` height="${height}"` : ""}></p>`;
}

test("page content rendering retains saved image dimensions after access consolidation", () => {
  const rendered = renderPageContent({ content: imageHtml("430", "287"), contentType: "html" });
  assert.equal(rendered.html, imageHtml("430", "287"));
  assert.equal(rendered.text, "Saved text");
});

for (const height of ["287", "286.6666666666667"]) {
  test(`page resize round-trip preserves width on image load with height ${height}`, async (context) => {
    let saved;
    await withMedia(context, imageHtml("480", "320"), async ({ editor, updates, loadImage, event }) => {
      await loadImage();
      const image = document.querySelector("img");
      Object.defineProperties(image, { width: { get: () => Number(editor.state.doc.nodeAt(imagePosition).attrs.width) }, height: { get: () => Number(editor.state.doc.nodeAt(imagePosition).attrs.height) } });
      await event(document.querySelector(".horizontal-resize-handle"), "mousedown", 480);
      await event(document, "mousemove", 430);
      await event(document, "mouseup", 430);
      assert.equal(String(editor.state.doc.nodeAt(imagePosition).attrs.width), "430");
      assert.ok(updates.some((transaction) => transaction.docChanged), "resizing must trigger the page update listener");
      await React.act(async () => {
        editor.commands.command(({ tr }) => { tr.setNodeMarkup(imagePosition, undefined, { ...editor.state.doc.nodeAt(imagePosition).attrs, height }); return true; });
      });
      saved = renderPageContent({ content: editor.getHTML(), contentType: "html" }).html;
      assert.match(saved, /width="430"/);
      assert.match(saved, /Saved text/);
      assert.doesNotMatch(saved, /style=/);
      if (height.includes(".")) assert.doesNotMatch(saved, /height=/);
    });
    await withMedia(context, saved, async ({ editor, updates, loadImage }) => {
      assert.equal(String(editor.state.doc.nodeAt(imagePosition).attrs.width), "430", "HTML parsing must retain the saved width");
      await loadImage();
      assert.equal(String(editor.state.doc.nodeAt(imagePosition).attrs.width), "430", "loading the image must not reset the saved width to 480");
      assert.equal(String(editor.state.doc.nodeAt(imagePosition).attrs.height), "287");
      assert.equal(updates.length, height.includes(".") ? 1 : 0, "only a missing height should need an update");
      assert.equal(document.querySelector("img").style.width, "430px");
      await loadImage();
      assert.equal(String(editor.state.doc.nodeAt(imagePosition).attrs.width), "430", "repeated load events must preserve width");
    });
  });
}

test("ticket description HTML uses the same node view and retains saved dimensions", async (context) => {
  await withMedia(context, imageHtml("430", "286.6666666666667"), async ({ editor, updates, loadImage }) => {
    await loadImage();
    assert.equal(String(editor.state.doc.nodeAt(imagePosition).attrs.width), "430");
    assert.equal(String(editor.state.doc.nodeAt(imagePosition).attrs.height), "286.6666666666667");
    assert.equal(updates.length, 0, "opening saved media should not dirty the document");
  });
});

async function setLoading(editor) {
  await React.act(async () => {
    editor.commands.command(({ tr }) => {
      const node = editor.state.doc.nodeAt(imagePosition);
      tr.setNodeMarkup(imagePosition, undefined, { ...node.attrs, isLoading: true });
      return true;
    });
  });
}

test("HTPR-9028 image corners use 4px on the image and its loading mask", async (context) => {
  await withMedia(context, imageHtml("430", "287"), async ({ editor, updates, loadImage }) => {
    const image = document.querySelector("img");
    assert.ok(image.classList.contains("rounded-[4px]"));
    assert.equal(image.classList.contains("rounded-lg"), false);
    await loadImage();
    assert.ok(image.classList.contains("rounded-[4px]"));
    assert.equal(image.style.width, "430px");
    assert.equal(String(editor.state.doc.nodeAt(imagePosition).attrs.width), "430");
    assert.equal(updates.length, 0, "opening saved media should not dirty the document");
    await setLoading(editor);
    const mask = document.querySelector(".bg-opacity-40");
    assert.ok(document.querySelector("img").classList.contains("rounded-[4px]"));
    assert.ok(document.querySelector("img").classList.contains("opacity-50"));
    assert.ok(mask.classList.contains("rounded-[4px]"));
    assert.equal(mask.classList.contains("rounded-lg"), false);
    assert.equal(document.querySelector("img").getAttribute("src"), source);
  });
});

test("HTPR-9028 image corners leave videos at 8px", async (context) => {
  await withMedia(context, `<p>Saved text<video src="${source}"></video></p>`, async () => {
    const video = document.querySelector("video");
    assert.ok(video, "the video node view must render");
    assert.ok(video.classList.contains("rounded-lg"));
    assert.equal(video.classList.contains("rounded-[4px]"), false);
  });
});

for (const width of [undefined, "100%", "0", "invalid"]) {
  test(`images without a usable saved width (${width}) still get initial dimensions`, async (context) => {
    await withMedia(context, imageHtml(width), async ({ editor, loadImage }) => {
      await loadImage();
      assert.equal(String(editor.state.doc.nodeAt(imagePosition).attrs.width), "480");
      assert.equal(String(editor.state.doc.nodeAt(imagePosition).attrs.height), "320");
    });
  });
}

const { toEditorHtml } = jiti(path.join(root, "src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/staticDescriptionHtml.ts"));
const picture = (name, attributes = "") => `<img src="https://files.hypertask.app/${name}.png"${attributes}>`;

function livePicture(html) {
  const dom = new JSDOM("");
  const names = ["window", "document", "navigator", "HTMLElement", "Element", "Node"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  for (const name of names) Object.defineProperty(global, name, { configurable: true, writable: true, value: dom.window[name] });
  try {
    const editor = new Editor({ element: null, extensions: [StarterKit, ResizableMedia], content: html });
    let node;
    editor.state.doc.descendants((child) => { if (child.type.name === "resizableMedia") node ??= child; });
    dom.window.document.body.innerHTML = renderToStaticMarkup(React.createElement(ResizableMediaNodeView, {
      node, editor: { isEditable: false }, deleteNode: () => {}, updateAttributes: () => {},
    }));
    editor.destroy();
    return dom.window.document.querySelector("img");
  } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  }
}

const staticDocument = (html) => new JSDOM(toEditorHtml(html)).window.document;
const lines = (paragraph) => [...paragraph.childNodes].map((node) =>
  node.nodeType === 3 ? node.textContent : node.className.includes("node-resizableMedia") ? "picture" : node.className.replace("ProseMirror-", ""));

test("HTPR-10738 the editor draws a picture at once, so nothing below it jumps up and back", () => {
  assert.ok(livePicture(`<p>${picture("a")}</p>`), "the first editor frame must already hold the picture");
});

for (const [name, attributes, width, height] of [
  ["without a saved size", "", "auto", "auto"],
  ["with a saved size", ' width="430" height="287"', "430px", "287px"],
  ["with a saved tall size", ' width="300" height="900"', "300px", "900px"],
]) {
  test(`HTPR-10738 a picture ${name} has one size before and after the editor takes over`, () => {
    const html = `<p>${picture("a", attributes)}</p>`;
    const first = staticDocument(html).querySelector('img[src$="a.png"]');
    const live = livePicture(html);
    assert.ok(live, "the first editor frame must already hold the picture");
    assert.equal(first.style.cssText, live.style.cssText);
    assert.equal(first.getAttribute("width"), live.getAttribute("width"));
    assert.equal(first.style.width, width);
    assert.equal(first.style.height, height);
  });
}

test("HTPR-10738 a picture keeps its margins while the editor takes over, before the editor's own styles arrive", () => {
  const html = `<p>${picture("a")}</p>`;
  const frames = (image) => [image.parentElement, image.parentElement.parentElement].map((frame) => [...frame.classList]);
  const [first, live] = [staticDocument(html).querySelector('img[src$="a.png"]'), livePicture(html)].map(frames);
  first.forEach((classes, index) => {
    assert.deepEqual(classes.filter((name) => !live[index].includes(name)), []);
    assert.deepEqual(live[index].filter((name) => name.startsWith("transition")), []);
  });
});

test("HTPR-10738 the first drawing keeps the empty lines the editor puts around pictures", () => {
  const drawn = (content) => lines(staticDocument(`<p>${content}</p>`).querySelector("p"));
  assert.deepEqual(drawn(picture("a")), ["separator", "picture", "separator", "trailingBreak"]);
  assert.deepEqual(drawn(`Before${picture("a")}`), ["Before", "picture", "separator", "trailingBreak"]);
  assert.deepEqual(drawn(`${picture("a")}after`), ["separator", "picture", "after"]);
  assert.deepEqual(drawn(picture("a") + picture("b")), ["separator", "picture", "separator", "picture", "separator", "trailingBreak"]);
});

test("HTPR-10738 emoji pictures, embedded data and files the browser cannot show stay as they were", () => {
  for (const content of [
    `<span data-type="emoji" data-name="ship">${picture("ship")}</span>`,
    '<img src="data:image/png;base64,AA">',
    '<img src="https://files.hypertask.app/photo.heic">',
  ]) assert.equal(toEditorHtml(`<p>${content}</p>`), `<p>${content}</p>`);
});
