const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { JSDOM } = require("jsdom");
const ts = require("typescript");
const { loadModule, loadSource } = require("./helpers/loadModule.cjs");

const BODY = `<div id="root"></div>
<section data-ai-chat-panel tabindex="-1" id="panel"><button id="header">Chat</button>
<div data-ai-chat-composer-root><div data-ai-chat-composer>
<div id="prompt" class="tiptap ProseMirror outline-none" contenteditable="true" tabindex="0"></div>
<textarea id="textarea"></textarea></div></div></section>
<div class="chatwindow" tabindex="-1" id="floating"></div>
<main id="workspace" tabindex="-1"><input id="search"></main>`;
const CHAT_TARGETS = ["prompt", "textarea", "panel", "header", "floating"];

async function withDom(run) {
  const dom = new JSDOM(BODY, { url: "https://app.hypertask.ai/project?id=15" });
  const names = ["window", "document", "navigator", "HTMLElement", "Element", "Node", "IS_REACT_ACT_ENVIRONMENT"];
  const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  for (const name of names) Object.defineProperty(global, name, {
    configurable: true, value: name === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[name],
  });
  const press = async (id, init) => {
    const target = document.getElementById(id);
    target.focus();
    const event = new dom.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    await React.act(async () => {
      target.dispatchEvent(event);
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    return event;
  };
  try {
    await run({ dom, press });
  } finally {
    dom.window.close();
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  }
}

const digit = (number, modifiers = { altKey: true }) => ({
  key: String(number), code: `Digit${number}`, keyCode: 48 + number, ...modifiers,
});

function loadDeclaration(file, name, globals) {
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(__dirname, "..", file), "utf8"), ts.ScriptTarget.Latest, true);
  let found;
  const visit = (node) => {
    if ((ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name?.getText(source) === name) {
      found = ts.isFunctionDeclaration(node) ? node.getText(source).replace(/^export /, "") : `const ${node.getText(source)}`;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(found, `${name} exists in ${file}`);
  return loadSource(`export ${found}`, {}, { globals })[name];
}

const shortcuts = loadModule("src/lib/constants/shortcuts.ts");
const typing = loadModule("src/lib/keyboard/sidebarChatTyping.ts");
const surfaces = loadModule("src/lib/keyboard/chatSurfaceFocus.ts");

function listenGlobally(isApple) {
  const opened = [];
  const handler = loadDeclaration("src/components/ProviderGlobal/GloablProviders.tsx", "handleKeyPress", {
    ...typing, ...shortcuts, isApple,
    showTrialModal: false, emailVerificationBlocking: false, pathname: "/inbox",
    areGlobalShortcutsEnabled: () => true,
    favorites: Array.from({ length: 9 }, (_, index) => ({ index: index + 1, project: { id: 101 + index } })),
    currentProjectIndex: undefined, setCurrentProjectIndex() {}, markBoardSwitchIntent() {},
    goToProjectShortcut: (id) => opened.push(id),
    KeyCodes: { ESCAPE: 27 },
  });
  document.addEventListener("keydown", typing.sidebarChatTypingCapture, true);
  document.addEventListener("keydown", handler);
  return opened;
}

async function mountBoard(isApple) {
  const file = "src/utils/helperFunctions/helperFunctions.ts";
  const returnIfModalOrInputActive = loadDeclaration(file, "returnIfModalOrInputActive", {});
  const throttle = loadDeclaration(file, "throttle", { returnIfModalOrInputActive });
  const opened = [];
  const project = { id: 15 };
  const atoms = { currentProjectAtom: {}, showCommandsAtom: {} };
  const useBoard = loadModule("src/hooks/Homepage/useHandleKeyDownOperations.ts", {
    "@/store": atoms,
    "@/lib/state": {
      useRecoilState: (atom) => React.useState(atom === atoms.showCommandsAtom ? { show: false } : false),
      useRecoilValue: (atom) => atom === atoms.currentProjectAtom ? project : {},
      useSetRecoilState: () => () => {},
    },
    jotai: { useStore: () => ({ get: () => null }) },
    "react-hot-toast": { default: () => {} },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/flags/keys": {},
    "@/lib/errors/userError": { notifyError() {} },
    "@/utils/helperFunctions/helperFunctions": { throttle, returnIfModalOrInputActive, isAIChatElementFocused: surfaces.isAIChatElementFocused },
    "@/lib/constants": { default: {} },
    "@/lib/constants/shortcuts": shortcuts,
    "@/lib/keyboard/taskShortcuts": { shouldIgnoreTaskShortcutTarget: () => true },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => isApple },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
    "@/lib/contexts/Kanban/KanbanContainer/KanbanModalContext": { useKanbanModalStatesContext: () => ({}) },
    "@tanstack/react-query": { useQueryClient: () => ({}) },
    "../General/useUndo": { useUndoContext: () => ({ undoData: [] }) },
    "../MultiPages/useUpdateTaskInBoards": { default: () => ({}) },
    "../RecoilRoot/useHypertasksRecoilStates": { default: () => ({ resetShowCommands() {} }) },
    "../useUniversalMovement": { useUniversalMovement: () => ({ refocus() {} }) },
    "../../utils/helperFunctions/Views/FilterHelperFunctions": {},
    "@/utils/helperFunctions/Views/SubtaskHelperFunction": {},
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": { getActiveSortingModeFromProject: () => "Manual" },
    "@/utils/helperFunctions/Views/EmptySectionsHelperFunction": {},
    "@/utils/api/global": {},
    "@/utils/generateRank": {},
    "@/models/enums": { CommandMode: {} },
    "@/hooks/Task Detail/useTimeTracking": {},
    "@/lib/constants/builtinViews": {},
    "./useShowArchivedOnBoard": { useToggleShowArchivedOnBoard: () => () => {} },
    "@/hooks/Homepage/Views/useKanbanViews": { default: () => ({}) },
  }).default;
  const columns = [];
  const Board = () => {
    useBoard({ initialSections: columns, filteredSections: columns, handleBoardChange: (index) => opened.push(index) });
    return null;
  };
  const root = require("react-dom/client").createRoot(document.getElementById("root"));
  await React.act(async () => root.render(React.createElement(Board)));
  return { opened, unmount: () => React.act(async () => root.unmount()) };
}

for (const [platform, isApple, modifiers] of [["Windows", false, { altKey: true }], ["Mac", true, { ctrlKey: true }]]) {
  test(`${platform}: every favorite key opens its board from the chat on other pages`, () => withDom(async ({ press }) => {
    const opened = listenGlobally(isApple);
    for (const target of CHAT_TARGETS) {
      for (let number = 1; number <= 9; number++) {
        assert.equal((await press(target, digit(number, modifiers))).defaultPrevented, true, `${target} ${number}`);
        assert.equal(opened.pop(), 100 + number, `${target} ${number}`);
      }
    }
  }));

  test(`${platform}: every favorite key opens its board from the chat on a Kanban board`, () => withDom(async ({ press }) => {
    const { opened, unmount } = await mountBoard(isApple);
    try {
      for (const target of [...CHAT_TARGETS, "workspace"]) {
        for (let number = 1; number <= 9; number++) {
          await press(target, digit(number, modifiers));
          assert.deepEqual(opened.splice(0), [number], `${target} ${number}`);
        }
      }
      await press("search", digit(1, modifiers));
      assert.deepEqual(opened, [], "a board input keeps its keys");
    } finally {
      await unmount();
    }
  }));
}

test("AltGr, plain digits and letters stay with the chat composer", () => withDom(async ({ press }) => {
  const globallyOpened = listenGlobally(false);
  const { opened, unmount } = await mountBoard(false);
  try {
    for (const target of ["prompt", "textarea"]) {
      for (const init of [
        digit(2, { ctrlKey: true, altKey: true }), digit(2, {}), digit(2, { altKey: true, shiftKey: true }),
        { key: "a", code: "KeyA", keyCode: 65 }, { key: "/", code: "Slash", keyCode: 191 },
      ]) assert.equal((await press(target, init)).defaultPrevented, false, `${target} ${init.code}`);
    }
    assert.deepEqual([globallyOpened, opened], [[], []]);
  } finally {
    await unmount();
  }
}));

test("the chat leaves Alt+2 to the board and keeps Option+2 for mentions", () => {
  const { dispatchChatShortcut, chatShortcutHint } = loadModule("src/lib/aiChat/chatShortcuts.ts");
  const dispatch = (isApple) => {
    const ran = [];
    const event = {
      ...digit(2), ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false,
      preventDefault() {}, stopPropagation() {},
    };
    dispatchChatShortcut(event, { insideChat: true, desktop: true, editable: true, isApple, run: (id) => ran.push(id) > 0 });
    return ran;
  };
  assert.deepEqual(dispatch(false), []);
  assert.deepEqual(dispatch(true), ["mention"]);
  assert.equal(chatShortcutHint("mention"), "@");
  assert.equal(chatShortcutHint("mention", true), "Option+2");
});
