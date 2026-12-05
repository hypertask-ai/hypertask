const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const classesOf = (element) => element.getAttribute("class").split(/\s+/);

function assertBorderlessRows(rows) {
  assert.ok(rows.length > 0, "no rows rendered");
  for (const row of rows) {
    const classes = classesOf(row);
    assert.ok(classes.includes("border-0"), classes.join(" "));
    assert.ok(!classes.includes("border"), classes.join(" "));
    assert.ok(!classes.includes("border-transparent"), classes.join(" "));
  }
}

function useDom(t) {
  const dom = new JSDOM('<div id="root"></div>');
  dom.window.matchMedia = () => ({ matches: false });
  const names = ["window", "document", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  global.window = dom.window;
  global.document = dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  });
  return dom;
}

test("@ mention rows render without the Bootstrap border and headings get their own padding", async (t) => {
  const dom = useDom(t);
  const { createRoot } = require("react-dom/client");
  const { default: MentionList } = loadModule("src/components/RTE/MentionList.tsx", {
    "@/store": { showMentionListAtom: {} },
    "@/lib/state": { useRecoilState: () => [false, () => {}] },
    "lucide-react": { FileText: () => null },
  });
  const items = [
    { type: "peopleHeading", name: "People", count: 2 },
    { type: "name", id: "1", name: "Ada Lovelace" },
    { type: "name", id: "2", name: "Grace Hopper" },
    { type: "agentHeading", name: "Agents", count: 1 },
    { type: "agent", id: "3", name: "QA agent" },
  ];
  const container = dom.window.document.getElementById("root");
  const root = createRoot(container);
  await React.act(async () => {
    root.render(React.createElement(MentionList, { items, query: "", command: () => {} }));
  });

  const list = container.querySelector('[data-testid="rte-mention-list"]');
  assert.ok(list, "mention list did not render");
  assert.ok(classesOf(list).includes("border-[1px]"));
  assert.ok(!classesOf(list).includes("border"));
  assertBorderlessRows([...list.querySelectorAll("button")]);
  assert.deepEqual([...list.querySelectorAll("button")].map((row) => row.textContent), ["Ada Lovelace", "Grace Hopper", "QA agent"]);
  const headings = [...list.querySelectorAll("h1")];
  assert.deepEqual(headings.map((heading) => heading.textContent), ["People", "Agents"]);
  for (const heading of headings) assert.ok(classesOf(heading).includes("px-2"));

  await React.act(async () => root.unmount());
});

test(": emoji rows render without the Bootstrap border", () => {
  const { EmojiList } = loadModule("src/components/RTE/EmojiList.tsx");
  const markup = renderToStaticMarkup(React.createElement(EmojiList, {
    items: [{ name: "smile", emoji: "😄" }, { name: "rocket", emoji: "🚀" }],
    command: () => {},
  }));
  const fragment = JSDOM.fragment(markup);
  assert.ok(fragment.querySelector('[data-testid="rte-emoji-list"]'), "emoji list did not render");
  assertBorderlessRows([...fragment.querySelectorAll("button")]);
});
