const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { hydrateRoot } = require("react-dom/client");
const { renderToString } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { atom: jotaiAtom } = require("jotai");
const { loadModule } = require("./helpers/loadModule.cjs");
const stateNoop = require("./stubs/state-noop.cjs");

function loadPageModules() {
  const { tasksPlayListAtom } = loadModule("src/store/index.ts", { "@/lib/state": stateNoop });
  const hydrated = loadModule("src/hooks/General/useHydrated.ts");
  const state = loadModule("src/lib/state.tsx", { "@/hooks/General/useHydrated": hydrated });
  const icon = () => React.createElement("svg");
  const TaskMovement = loadModule("src/components/PageComponents/TaskDetail/TaskMovement.tsx", {
    "@/components/Common/Tooltip": { default: () => null },
    "@/store": { tasksPlayListAtom, showAIChatInterfaceAtom: jotaiAtom(false), isAiChatSidebarModeAtom: jotaiAtom(false) },
    "lucide-react": { ChevronUp: icon, ChevronDown: icon },
    "@/lib/state": state,
    "@/lib/taskDetailSwipe": loadModule("src/lib/taskDetailSwipe.ts"),
  }).default;
  return () => React.createElement(state.StateRoot, null, React.createElement(TaskMovement, {
    currentItemInTasksPlaylist: { projectId: 339, uniqueIndex: 1816 },
    navigateToNextTask: () => {},
    navigateToPreviousTask: () => {},
  }));
}

const savedPlaylist = [
  { id: 61009, projectId: 339, uniqueIndex: 1815 },
  { id: 61010, projectId: 339, uniqueIndex: 1816 },
];

test("reloading a ticket opened from a board hydrates the server HTML and then shows the saved playlist position", async (t) => {
  const previous = new Map(["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]));
  t.after(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
  });
  delete global.window;
  delete global.document;
  const serverHtml = renderToString(React.createElement(loadPageModules()));
  assert.doesNotMatch(serverHtml, /\/ 2/);

  const dom = new JSDOM(`<div id="root">${serverHtml}</div>`, { url: "https://app.hypertask.ai/detail/project-339/1816" });
  t.after(() => dom.window.close());
  dom.window.sessionStorage.setItem("tasksPlayListAtom", JSON.stringify(savedPlaylist));
  global.window = dom.window;
  global.document = dom.window.document;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const ClientPage = loadPageModules();

  const hydrationErrors = [];
  let reactRoot;
  await React.act(async () => {
    reactRoot = hydrateRoot(document.getElementById("root"), React.createElement(ClientPage), {
      onRecoverableError: (error) => hydrationErrors.push(error.message.split("\n")[0]),
    });
  });
  const textAfterHydration = document.getElementById("root").textContent;
  await React.act(async () => reactRoot.unmount());

  assert.deepEqual(hydrationErrors, []);
  assert.match(textAfterHydration, /2 \/ 2/);
  assert.deepEqual(JSON.parse(dom.window.sessionStorage.getItem("tasksPlayListAtom")), savedPlaylist);
});
