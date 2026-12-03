const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const FULL_DOCUMENT = '<!doctype html><html><head><style>body{color:#eee}</style></head><body><h1>Report</h1></body></html>';
const PIXEL = '<img src="data:image/png;base64,iVBORw0KGgo=" alt="px">';

function loadStandalone() {
  return loadModule("src/utils/controllers/pages/standaloneContent.ts");
}

test("a self-contained HTML page is stored as an isolated document", async () => {
  const { storedPageContentType } = loadStandalone();
  assert.equal(
    await storedPageContentType({ content: FULL_DOCUMENT, contentType: "html", userId: 7 }),
    "html_canvas",
  );
});

test("an inline data image alone is enough to keep the page intact", async () => {
  const { storedPageContentType } = loadStandalone();
  assert.equal(
    await storedPageContentType({ content: `<p>chart</p>${PIXEL}`, contentType: "html", userId: 7 }),
    "html_canvas",
  );
});

test("a plain HTML snippet keeps the page's current appearance", async () => {
  const { storedPageContentType, isSelfContainedDocument } = loadStandalone();
  assert.equal(isSelfContainedDocument("<p>Just <strong>words</strong> and <a href=\"/x\">a link</a></p>"), false);
  assert.equal(
    await storedPageContentType({ content: "<h1>Plain</h1><p>words</p>", contentType: "html", userId: 7 }),
    "html",
  );
});

test("a lazy-loading snippet whose data-src holds the image stays plain", async () => {
  const { isSelfContainedDocument, storedPageContentType } = loadStandalone();
  const lazy = '<p>photo</p><img data-src="data:image/png;base64,iVBORw0KGgo=" src="/photo.png" alt="px">';
  assert.equal(isSelfContainedDocument(lazy), false);
  assert.equal(await storedPageContentType({ content: lazy, contentType: "html", userId: 7 }), "html");
});

test("markdown and explicit canvas content are left alone", async () => {
  const { storedPageContentType } = loadStandalone();
  assert.equal(
    await storedPageContentType({ content: FULL_DOCUMENT, contentType: "markdown", userId: 7 }),
    "markdown",
  );
  assert.equal(
    await storedPageContentType({ content: FULL_DOCUMENT, contentType: "html_canvas", userId: 7 }),
    "html_canvas",
  );
});

test("every page writer asks for the stored content type", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.resolve(__dirname, "..");
  for (const file of [
    "src/lib/mcp/operations/pages/create/operation.ts",
    "src/lib/mcp/operations/pages/update/operation.ts",
    "src/app/api/pages/create/route.ts",
    "src/app/api/pages/[publicId]/route.ts",
    "src/lib/ai/tools/createPage.ts",
    "src/lib/ai/tools/updatePage.ts",
  ]) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    assert.match(source, /import \{ storedPageContentType \} from ["']@\/utils\/controllers\/pages\/standaloneContent["']/, file);
    assert.match(source, /await storedPageContentType\(\{/, file);
  }
});
