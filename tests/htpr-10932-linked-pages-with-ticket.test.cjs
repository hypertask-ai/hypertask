const assert = require("node:assert/strict");
const test = require("node:test");
const { JSDOM } = require("jsdom");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const FOLDER = "src/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/DescriptionSubTasks";
const notes = { id: 4, publicId: "page-4", title: "Launch notes", updatedAt: null };
const plan = { id: 5, publicId: "page-5", title: "Launch plan", updatedAt: null };

function ticketPages(currentTask) {
  const ticket = { useTaskContext: () => ({ editMode: "view", currentTask }) };
  const context = loadModule(`${FOLDER}/TaskPagesContext.tsx`, {
    "next/navigation": { useRouter: () => ({ push: () => {} }) },
    "@/lib/contexts/TaskDetail/TaskProvider": ticket,
  });
  const Panel = loadModule(`${FOLDER}/DescriptionPages.tsx`, {
    "next/link": { default: ({ children }) => React.createElement("a", null, children) },
    "next/navigation": { useRouter: () => ({ push: () => {} }) },
    "@/components/Modals/OptionPicker": { default: () => null },
    "@/lib/contexts/TaskDetail/TaskProvider": ticket,
    "./TaskPagesContext": context,
  }).default;
  let refetch;
  const Probe = () => {
    refetch = context.useTaskPages().refetch;
    return null;
  };
  return {
    view: () => React.createElement(context.TaskPagesProvider, null, React.createElement(Panel), React.createElement(Probe)),
    refetch: () => refetch(),
  };
}

async function inBrowser(run) {
  const dom = new JSDOM("<div id='root'></div>", { url: "https://app.hypertask.ai/detail/project-15/7" });
  const replaced = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true, fetch: undefined };
  const previous = Object.fromEntries(Object.keys(replaced).map((key) => [key, global[key]]));
  const answers = [];
  replaced.fetch = () => new Promise((resolve) => answers.push((pages) => resolve({ ok: true, json: async () => ({ pages }) })));
  Object.assign(global, replaced);
  const root = require("react-dom/client").createRoot(document.getElementById("root"));
  try {
    await run({ root, answers, text: () => document.getElementById("root").textContent });
  } finally {
    await React.act(async () => root.unmount());
    Object.assign(global, previous);
  }
}

test("a ticket's linked pages are in its very first picture", () => {
  const { view } = ticketPages({ id: 42, projectId: 15, uniqueIndex: 7, pageLinks: [{ page: notes }] });
  const html = renderToStaticMarkup(view());
  assert.match(html, /Pages \(1\)/);
  assert.match(html, /Launch notes/);
});

test("linked pages stay on screen while the list refreshes, then show the newest list", async () => {
  await inBrowser(async ({ root, answers, text }) => {
    const { view, refetch } = ticketPages({ id: 42, projectId: 15, uniqueIndex: 7, pageLinks: [{ page: notes }] });
    await React.act(async () => root.render(view()));
    assert.match(text(), /Launch notes/);
    await React.act(async () => answers[0]([notes, plan]));
    assert.match(text(), /Pages \(2\).*Launch plan/);
    await React.act(async () => refetch());
    assert.match(text(), /Pages \(2\).*Launch plan/);
    await React.act(async () => answers[1]([plan]));
    assert.match(text(), /Pages \(1\)/);
    assert.doesNotMatch(text(), /Launch notes/);
  });
});

test("a ticket loaded without its pages still gets them from the list", async () => {
  await inBrowser(async ({ root, answers, text }) => {
    const { view } = ticketPages({ id: 42, projectId: 15, uniqueIndex: 7 });
    await React.act(async () => root.render(view()));
    assert.equal(text(), "");
    await React.act(async () => answers[0]([notes]));
    assert.match(text(), /Launch notes/);
  });
});

function ticketReader({ enabled = true, findMany }) {
  return loadModule("src/utils/controllers/taskDetail/linkedPages.ts", {
    "@/lib/flags": { isFeatureEnabled: async () => enabled },
    "@/lib/prisma": { default: { pageTaskLink: { findMany } } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ teamId: { not: null }, OR: [{ ownerId: userId }] }) },
  }).linkedPages;
}

test("a ticket only brings pages its reader can open", async () => {
  let asked;
  const read = ticketReader({ findMany: async (query) => { asked = query.where; return [{ page: notes }]; } });
  assert.deepEqual(await read({ uniqueIndex: 7 }, 6), [{ page: notes }]);
  assert.deepEqual(asked, {
    removedAt: null,
    task: { uniqueIndex: 7 },
    page: { archived: false, project: { status: "Normal", teamId: { not: null }, OR: [{ ownerId: 6 }] } },
  });
});

test("a ticket still opens when its pages cannot be read or the switch is off", async () => {
  const failing = async () => { throw new Error("database busy"); };
  assert.equal(await ticketReader({ findMany: failing })({ uniqueIndex: 7 }, 6), undefined);
  assert.equal(await ticketReader({ enabled: false, findMany: failing })({ uniqueIndex: 7 }, 6), undefined);
});
