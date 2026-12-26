const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const React = require("react");
const { renderToPipeableStream } = require("react-dom/server");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule, root } = require("./helpers/loadModule.cjs");

const BOUNDARY = "src/app/detail/[...slug]/TicketDocumentBoundary.tsx";
function boundary() {
  assert.ok(fs.existsSync(path.join(root, BOUNDARY)), "the ticket page hides its own content behind a loading text");
  return loadModule(BOUNDARY).default;
}
const longTicket = () => React.createElement("article", null,
  Array.from({ length: 400 }, (_, row) => React.createElement("p", { key: row }, `Row ${row} of a ticket that is longer than one streaming chunk`)));

const serverHtml = (element) => new Promise((resolve, reject) => {
  const output = new PassThrough();
  let html = "";
  output.on("data", (chunk) => { html += chunk; });
  output.on("end", () => resolve(html));
  const { pipe } = renderToPipeableStream(element, { onShellReady: () => pipe(output), onError: reject });
});

test("a long ticket arrives in place, without a loading text in front of it", async () => {
  const html = await serverHtml(React.createElement(boundary(), null, longTicket()));
  assert.match(html, /Row 399/);
  assert.doesNotMatch(html, /Loading\.\.\./);
  assert.doesNotMatch(html, /<div hidden/);
});

test("a ticket opened inside the app may still wait behind the loading text", async (t) => {
  const Boundary = boundary();
  const dom = new JSDOM('<div id="root"></div>');
  const names = ["window", "document", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  Object.assign(global, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  t.after(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
    dom.window.close();
  });
  const forever = new Promise(() => {});
  const Waiting = () => React.use(forever);
  const container = document.getElementById("root");
  const reactRoot = createRoot(container);
  await React.act(async () => reactRoot.render(React.createElement(Boundary, null, React.createElement(Waiting))));
  assert.equal(container.textContent, "Loading...");
  await React.act(async () => reactRoot.unmount());
});

test("the ticket page draws its content through that boundary", () => {
  const page = fs.readFileSync(path.join(root, "src/app/detail/[...slug]/page.tsx"), "utf8");
  assert.match(page, /<TicketDocumentBoundary>[\s\S]*<TaskDetail/);
});
