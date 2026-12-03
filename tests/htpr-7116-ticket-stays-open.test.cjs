const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createJiti } = require("jiti");

const root = path.resolve(__dirname, "..");
const jiti = createJiti(__filename, { fsCache: false, interopDefault: true, alias: { "@": path.join(root, "src") } });

test("react keeps a shown boundary for a suspending transition and hides it for an urgent update", async () => {
  const { JSDOM } = require("jsdom");
  const dom = new JSDOM("<!doctype html><div id=root></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  {
    const React = require("react");
    const { createRoot } = require("react-dom/client");
    const run = async (useTransition) => {
      let resolve;
      const chunk = new Promise((r) => { resolve = r; });
      const Editor = React.lazy(() => chunk);
      let reveal;
      function Ticket() {
        const [ready, setReady] = React.useState(false);
        reveal = () => (useTransition ? React.startTransition(() => setReady(true)) : setReady(true));
        return React.createElement("div", { id: "ticket" }, "Title", ready ? React.createElement(Editor) : null);
      }
      const container = document.createElement("div");
      const root = createRoot(container);
      await React.act(async () => {
        root.render(React.createElement(React.Suspense, { fallback: null }, React.createElement(Ticket)));
      });
      await React.act(async () => { reveal(); });
      const ticket = container.querySelector("#ticket");
      const hidden = !ticket || ticket.style.display === "none";
      await React.act(async () => { resolve({ default: () => React.createElement("span", null, "editor") }); await chunk; });
      root.unmount();
      return hidden;
    };
    assert.equal(await run(false), true, "urgent update re-hides the shown ticket (the bug)");
    assert.equal(await run(true), false, "transition keeps the shown ticket (the fix)");
  }
});
