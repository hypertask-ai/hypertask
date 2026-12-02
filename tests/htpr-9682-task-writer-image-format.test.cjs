const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const load = require("jiti")(__filename, { alias: { "@": path.join(root, "src") }, fsCache: false });
const magicBytes = load(path.join(root, "src/lib/mcp/attachments/magicBytes.ts"));

function loadEditorAi() {
  const filename = path.join(root, "src/app/api/ai/_lib/editorAi.ts");
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  vm.runInNewContext(code, {
    module: loadedModule, exports: loadedModule.exports,
    require: (id) => {
      if (id === "@/lib/mcp/attachments/magicBytes") return magicBytes;
      if (id.startsWith("@/") || id.startsWith("./")) return {};
      return require(id);
    },
    Buffer, URL, TextDecoder, TextEncoder, Error, ReadableStream, Response, AbortController,
    console: { log() {}, info() {}, warn() {}, error() {} },
  }, { filename });
  return loadedModule.exports;
}

const { createTaskWriterUserContent } = loadEditorAi();

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(120)]);
const heic = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(120)]);
const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(120)]);
const dataUrl = (mime, bytes) => `data:${mime};base64,${bytes.toString("base64")}`;

test("HTPR-9682 drops an image whose bytes the model cannot read", () => {
  const content = createTaskWriterUserContent("Write a task", [
    { fileName: "screen.png", url: dataUrl("image/png", png), mimeType: "image/png" },
    { fileName: "IMG_0001.png", url: dataUrl("image/png", heic), mimeType: "image/png" },
  ]);
  assert.equal(content.length, 2);
  assert.equal(content[0].type, "text");
  assert.equal(content[1].filename, "screen.png");
  assert.equal(content[1].mediaType, "image/png");
});

test("HTPR-9682 labels an image by its real bytes", () => {
  const content = createTaskWriterUserContent("Write a task", [
    { fileName: "photo.jpg", url: dataUrl("image/jpeg", png), mimeType: "image/jpeg" },
    { fileName: "raw.png", base64: png.toString("base64"), mimeType: "image/png" },
  ]);
  assert.deepEqual([...content.slice(1).map((part) => part.mediaType)], ["image/png", "image/png"]);
  assert.equal(content[1].data.data, png.toString("base64"));
});

test("HTPR-9682 leaves documents and image links untouched", () => {
  const content = createTaskWriterUserContent("Write a task", [
    { fileName: "spec.pdf", url: dataUrl("application/pdf", pdf), mimeType: "application/pdf" },
    { fileName: "remote.png", url: "https://example.com/remote.png", mimeType: "image/png" },
  ]);
  assert.equal(content[1].mediaType, "application/pdf");
  assert.equal(content[1].data.data, pdf.toString("base64"));
  assert.equal(content[2].mediaType, "image/png");
  assert.equal(String(content[2].data), "https://example.com/remote.png");
});

test("HTPR-9682 sends text alone when every image is unreadable", () => {
  const content = createTaskWriterUserContent("Write a task", [
    { fileName: "IMG_0002.jpg", url: dataUrl("image/jpeg", heic), mimeType: "image/jpeg" },
  ]);
  assert.equal(content, "Write a task");
});
