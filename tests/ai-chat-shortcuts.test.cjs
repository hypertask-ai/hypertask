const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { JSDOM } = require("jsdom");
const { load } = require("./task-route-loader.cjs");

const registry = load("src/lib/aiChat/chatShortcuts.ts", {});
const flag = load("src/lib/flags/definitions/htpr-7766-chat-shortcuts.ts", {});
const chatComposerFocus = load("src/lib/keyboard/chatSurfaceFocus.ts", {});
const noop = () => {};

function loadHook(mocks) {
  const file = "src/hooks/MultiPages/AIChat/useChatShortcuts.tsx";
  const compiled = ts.transpileModule(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    fileName: file,
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", compiled)((name) => {
    if (name === "react/jsx-runtime") return require(name);
    assert.ok(Object.hasOwn(mocks, name), `Unexpected dependency ${name}`);
    return { __esModule: true, ...mocks[name] };
  }, loaded, loaded.exports);
  return loaded.exports.useChatShortcuts;
}

function fixture(surface, { enabled = true, width = 1440, active = true, swapSurface = null } = {}) {
  const dom = new JSDOM(`<input id="board"><section data-ai-chat-surface="${surface}" tabindex="-1">
    <button id="header">Chat</button><div data-ai-chat-scope><button id="scope">Scope</button></div>
    <div data-ai-chat-model><button id="model">Model</button></div><div data-ai-chat-composer>
    <div class="ProseMirror" contenteditable="true" tabindex="0"></div>
    <button data-ai-chat-recorder>Mic</button><button data-ai-chat-recording-submit>Send recording</button>
    <button data-ai-chat-recording-cancel>Cancel recording</button></div></section>
    <section data-ai-chat-surface="other"><textarea id="other"></textarea></section>`, { pretendToBeVisual: true });
  dom.window.innerWidth = width;
  const saved = new Map();
  const frames = [];
  for (const name of ["window", "document", "HTMLElement", "HTMLInputElement", "requestAnimationFrame"]) {
    saved.set(name, Object.getOwnPropertyDescriptor(global, name));
    global[name] = name === "requestAnimationFrame" ? (callback) => { frames.push(callback); } : name === "window" ? dom.window : name === "document" ? dom.window.document : dom.window[name];
  }
  const root = document.querySelector("section");
  const composer = root.querySelector(".ProseMirror");
  composer.getClientRects = () => [{ width: 500, height: 40 }];
  const actions = [];
  const sessions = ["a", "b", "c"].map((id, index) => ({ id, title: `Chat ${id}`, updatedAt: new Date(2026, 9, 26 - index).toISOString() }));
  const context = {
    sessions, historySessions: sessions, sessionPagingEnabled: true, currentSession: sessions[1],
    minimized: false, isTyping: false, isRecording: false,
    restoreChat: () => { context.minimized = false; actions.push("restore"); },
    startNewSession: async () => { actions.push("new"); },
    refreshHistorySessions: async () => { actions.push("refresh"); },
    selectSession: (id) => { actions.push(`select:${id}`); context.currentSession = sessions.find((session) => session.id === id); },
    handleAttachmentClick: () => actions.push("attach"), handleAddContext: () => actions.push("mention"),
    handleCancelStream: () => actions.push("stop"), deleteSession: async (id) => actions.push(`delete:${id}`),
    mentionFlag: false, isSidebarMode: true, toggleSidebarMode: () => actions.push("toggle-sidebar"),
    setAiChatAutoOpenSuppressed: () => actions.push("unsuppress"),
  };
  const { createAiChatKeyboard } = load("src/hooks/MultiPages/AIChat/aiChatKeyboard.ts", {
    "@/lib/constants/keyboard-handler": { KeyCodes: { ENTER: 13, ESCAPE: 27, Q: 81, U: 85, D: 68 } },
    "@/lib/configs/general.config": { DIV_ID_CONSTANTS: { aiMentionList: "mentions" } },
    "@/lib/skills/slashSkills": { SLASH_MENU_DOM_ID: "slash-menu" },
    "./aiChatShared": { MOBILE_VIEWPORT_MAX_PX: 768 },
  });
  context.tiptapKeydown = (event) => createAiChatKeyboard({
    isApple: false, editor: { isEmpty: false },
    showMentionList: context.mentionFlag,
    handleSendMessage: () => actions.push("send"), fileUpload: {},
  }, { focusedShortcuts: true }).tiptapKeydown(event);
  for (const id of ["scope", "model"]) root.querySelector(`#${id}`).onclick = () => actions.push(id);
  root.querySelector("[data-ai-chat-recorder]").onclick = () => actions.push("mic");
  root.querySelector("[data-ai-chat-recording-submit]").onclick = () => actions.push("dictation-submit");
  root.querySelector("[data-ai-chat-recording-cancel]").onclick = () => actions.push("dictation-cancel");
  let pins = [], index = 0, slots = [], hook;
  const useChatShortcuts = loadHook({
    react: {
      useRef: (current) => slots[index++] ??= { current },
      useState: (initial) => { const slot = index++; if (!(slot in slots)) slots[slot] = initial; return [slots[slot], (next) => { slots[slot] = next; }]; },
    },
    "react-hot-toast": { default: { error: (message) => actions.push(message) } },
    "@/lib/state": { useRecoilState: () => [pins, (next) => { pins = next(pins); }] },
    "@/store": {},
    "@/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context": { useAiChatContext: () => context },
    "@/hooks/useFlag": { useFlag: (key) => { if (key === "htpr-8334-multi-chat-windows") return false; assert.equal(key, flag.default.key); return enabled; } },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/lib/errors/userError": { notifyError: (_error, options) => actions.push(options?.fallback ?? "") },
    "@/lib/flags/definitions/htpr-7766-chat-shortcuts": flag,
    "@/lib/aiChat/chatShortcuts": registry,
    "@/lib/keyboard/chatSurfaceFocus": chatComposerFocus,
    "@/components/Modals/OptionPicker": { default: "OptionPicker" },
    "@/lib/configs/general.config": { DIV_ID_CONSTANTS: { aiMentionList: "mentions" } },
    "@/lib/skills/slashSkills": { SLASH_MENU_DOM_ID: "slash-menu" },
    "next/navigation": { useRouter: () => ({ push: (path) => { actions.push(`navigate:${path}`); if (swapSurface) swapSurface(); } }) },
    "@/lib/aiChatDisplayMode": {
      buildFullScreenChatPath: (returnPath, sessionId) =>
        `${sessionId ? `/chat/${sessionId}` : "/chat"}?return_to=${encodeURIComponent(returnPath)}`,
    },
  });
  const render = () => {
    index = 0;
    hook = useChatShortcuts({
      enabled,
      active,
      onExpand: surface === "fullscreen" ? () => { actions.push("exit-fullscreen"); if (swapSurface) swapSurface(); } : undefined,
    });
    hook.surfaceRef(root);
    return hook;
  };
  render();
  root.querySelector("[data-ai-chat-composer]").addEventListener("keydown", (event) => context.tiptapKeydown(event));
  root.addEventListener("keydown", (nativeEvent) => {
    const event = {
      nativeEvent, target: nativeEvent.target, currentTarget: root,
      key: nativeEvent.key, code: nativeEvent.code, keyCode: nativeEvent.keyCode, ctrlKey: nativeEvent.ctrlKey, metaKey: nativeEvent.metaKey,
      altKey: nativeEvent.altKey, shiftKey: nativeEvent.shiftKey,
      get defaultPrevented() { return nativeEvent.defaultPrevented; },
      preventDefault: () => nativeEvent.preventDefault(), stopPropagation: () => nativeEvent.stopPropagation(),
    };
    hook.onKeyDownCapture(event);
  }, true);
  const flush = () => { while (frames.length) frames.shift()(); };
  const press = (key, modifiers = {}, target = composer) => {
    target.focus();
    const event = new dom.window.KeyboardEvent("keydown", { key, keyCode: key === "Enter" ? 13 : key === "Escape" ? 27 : 0, bubbles: true, cancelable: true, ...modifiers });
    target.dispatchEvent(event); flush(); return event;
  };
  return {
    dom, root, composer, actions, context, render, press, flush, pins: () => pins,
    close: () => { dom.window.close(); for (const [name, value] of saved) { if (value) Object.defineProperty(global, name, value); else delete global[name]; } },
  };
}

for (const surface of ["fullscreen", "sidebar", "floating"]) {
  test(`${surface}: every shortcut uses existing actions and returns local composer focus`, async () => {
    const f = fixture(surface);
    try {
      for (const [key, modifiers, expected] of [
        ["b", { ctrlKey: true, shiftKey: true }, "scope"], ["m", { ctrlKey: true, shiftKey: true }, "model"],
        ["u", { ctrlKey: true }, "attach"], ["d", { ctrlKey: true, shiftKey: true }, "mic"],
        ["2", { altKey: true }, "mention"], ["Enter", {}, "send"], ["Enter", { ctrlKey: true }, "send"],
      ]) {
        assert.equal(f.press(key, modifiers).defaultPrevented, true);
        assert.equal(f.actions.at(-1), expected);
      }
      const expandEvent = f.press("e", { ctrlKey: true, shiftKey: true });
      assert.equal(expandEvent.defaultPrevented, true);
      if (surface === "fullscreen") {
        assert.equal(f.actions.at(-1), "exit-fullscreen");
      } else {
        assert.match(f.actions.at(-1), /^navigate:\/chat/);
        assert.ok(f.actions.includes("restore"));
        assert.ok(f.actions.includes("unsuppress"));
      }
      f.context.isTyping = true;
      assert.equal(f.press("Escape").defaultPrevented, true);
      assert.equal(f.actions.at(-1), "stop");
      f.context.isRecording = true;
      f.press("d", { ctrlKey: true, shiftKey: true });
      assert.equal(f.actions.at(-1), "dictation-submit");
      f.press("Enter"); assert.equal(f.actions.at(-1), "dictation-submit");
      f.press("Escape"); assert.equal(f.actions.at(-1), "dictation-cancel");
      f.context.isRecording = false;
      f.press("Tab", { ctrlKey: true }); assert.equal(f.actions.at(-1), "select:c");
      f.press("ArrowUp", { altKey: true }); assert.equal(f.actions.at(-1), "select:b");
      f.press("p", { ctrlKey: true, shiftKey: true }); assert.deepEqual(f.pins(), ["b"]);
      f.render(); f.press("p", { ctrlKey: true, shiftKey: true }); assert.deepEqual(f.pins(), []);
      f.context.minimized = true;
      f.press("q", { ctrlKey: true }, f.root.querySelector("#header"));
      assert.equal(f.context.minimized, false);
      assert.equal(document.activeElement === f.composer, true, "focus stays in the owning composer");
      f.press("o", { ctrlKey: true, shiftKey: true });
      await new Promise((resolve) => setImmediate(resolve)); f.flush();
      assert.equal(f.actions.filter((action) => action === "new").length, 1);
      assert.equal(document.activeElement === f.composer, true, "focus stays in the owning composer");
      f.dom.window.confirm = () => false;
      f.press("Backspace", { ctrlKey: true, shiftKey: true }); assert.ok(!f.actions.includes("delete:b"));
      f.dom.window.confirm = () => true;
      f.press("Backspace", { ctrlKey: true, shiftKey: true }); assert.equal(f.actions.at(-1), "delete:b");
      await new Promise((resolve) => setImmediate(resolve)); f.flush();
    } finally { f.close(); }
  });

  test(`${surface}: searchable help and session picker share the complete registry`, () => {
    const f = fixture(surface);
    try {
      f.press("/", { altKey: true });
      let modal = f.render().modal;
      assert.equal(modal.props.header, "Chat shortcuts");
      assert.equal(modal.props.options.length, 16);
      assert.deepEqual(modal.props.options.map((option) => option.hint), registry.CHAT_SHORTCUTS.map((shortcut) => registry.chatShortcutHint(shortcut.id)));
      modal.props.onClose(); f.flush(); assert.equal(document.activeElement === f.composer, true, "focus stays in the owning composer");
      f.press("f", { ctrlKey: true, shiftKey: true });
      modal = f.render().modal;
      assert.equal(modal.props.header, "Search chats");
      assert.deepEqual(modal.props.options.map((option) => option.id), ["a", "b", "c"]);
      modal.props.onSelect({ id: "c" }); f.flush();
      assert.equal(f.actions.at(-1), "select:c");
      assert.equal(document.activeElement === f.composer, true, "focus stays in the owning composer");
    } finally { f.close(); }
  });
}

test("board keys, other inputs, other windows, composition, repeats, phone and rollback remain untouched", () => {
  for (const config of [{}, { enabled: false }, { width: 390 }]) {
    const f = fixture("sidebar", config);
    try {
      const model = f.root.querySelector("[data-ai-chat-model]");
      f.root.querySelector("[data-ai-chat-composer]").append(model);
      assert.equal(f.press("Enter", {}, model.querySelector("button")).defaultPrevented, false);
      const controlled = document.createElement("div");
      controlled.setAttribute("data-agent-chat-ai-composer", "true");
      controlled.setAttribute("data-ai-chat-composer", "");
      controlled.innerHTML = '<textarea></textarea>';
      f.root.append(controlled);
      assert.equal(f.press("Enter", {}, controlled.querySelector("textarea")).defaultPrevented, false);
      assert.equal(f.press("u", { ctrlKey: true }, controlled.querySelector("textarea")).defaultPrevented, false);
      const unchanged = ["c", "j", "k", "/", "?", "Enter"];
      for (const key of unchanged) assert.equal(f.press(key, {}, document.getElementById("board")).defaultPrevented, false);
      for (const key of ["c", "j", "k", "/", "?"]) assert.equal(f.press(key).defaultPrevented, false);
      assert.equal(f.press("k", { ctrlKey: true }).defaultPrevented, false);
      assert.equal(f.press("Enter", { shiftKey: true }).defaultPrevented, false);
      assert.equal(f.press("o", { ctrlKey: true, shiftKey: true, isComposing: true }).defaultPrevented, false);
      assert.equal(f.press("o", { ctrlKey: true, shiftKey: true, repeat: true }).defaultPrevented, false);
      assert.equal(f.press("u", { ctrlKey: true }, document.getElementById("other")).defaultPrevented, false);
      if (config.enabled === false || config.width === 390) {
        assert.equal(f.press("o", { ctrlKey: true, shiftKey: true }).defaultPrevented, false);
      } else {
        const mentions = document.createElement("div"); mentions.id = "mentions"; document.body.append(mentions);
        assert.equal(f.press("Enter").defaultPrevented, false);
      }
      assert.deepEqual(f.actions, []);
    } finally { f.close(); }
  }
});

for (const surface of ["fullscreen", "sidebar", "floating"]) {
  for (const outcome of ["success", "failure", "superseded"]) {
    test(`${surface}: ${outcome} creation never reclaims workspace focus`, async () => {
      const f = fixture(surface);
      try {
        let resolve, reject;
        f.context.startNewSession = () => new Promise((done, fail) => { resolve = done; reject = fail; });
        f.press("o", { ctrlKey: true, shiftKey: true });
        await new Promise((done) => setImmediate(done));
        const board = document.getElementById("board");
        board.focus();
        if (outcome === "failure") reject(new Error("Unavailable"));
        else resolve(outcome === "success" ? { id: "new" } : undefined);
        await new Promise((done) => setImmediate(done));
        f.flush();
        assert.equal(document.activeElement === board, true, "completion must leave workspace focus untouched");
        assert.equal(f.actions.includes("Couldn’t start a new chat. Try again."), outcome === "failure");
      } finally { f.close(); }
    });
  }
}

for (const surface of ["sidebar", "floating"]) {
  test(`${surface}: keyboard search can load and select older history pages`, async () => {
    const f = fixture(surface);
    try {
      f.context.hasMoreSessions = true;
      f.context.loadMoreSessions = async () => {
        f.context.historySessions = [...f.context.historySessions, { id: "older", title: "Older chat", updatedAt: "2026-01-01" }];
        f.context.hasMoreSessions = false;
      };
      f.press("f", { ctrlKey: true, shiftKey: true });
      let modal = f.render().modal;
      assert.equal(typeof modal.props.onLoadMore, "function");
      await modal.props.onLoadMore();
      modal = f.render().modal;
      assert.equal(modal.props.onLoadMore, undefined);
      assert.deepEqual(modal.props.options.map((option) => option.id), ["a", "b", "c", "older"]);
      modal.props.onSelect({ id: "older" });
      f.flush();
      assert.equal(f.actions.at(-1), "select:older");
      assert.equal(document.activeElement === f.composer, true);
    } finally { f.close(); }
  });
}

test("session navigation respects order and boundaries without wrapping", () => {
  assert.equal(registry.adjacentChatSession(["a", "b"], "b", "next"), undefined);
  assert.equal(registry.adjacentChatSession(["a", "b"], "a", "previous"), undefined);
  assert.equal(registry.adjacentChatSession(["a", "b"], undefined, "next"), undefined);
  assert.equal(registry.adjacentChatSession([], undefined, "previous"), undefined);
  assert.equal(registry.chatShortcutHint("new", true), "Cmd+Shift+O");
  assert.equal(registry.chatShortcutHint("focus", true), "Ctrl+Q");
  assert.equal(flag.default.defaultMode, "OWNER_AND_QA");
  assert.equal(flag.default.releaseRisk.highRisk, "data-deletion");
});

test("Option shortcuts use physical codes on Apple layouts", () => {
  const f = fixture("floating");
  try {
    f.press("™", { altKey: true, code: "Digit2" });
    assert.equal(f.actions.at(-1), "mention");
    f.press("÷", { altKey: true, code: "Slash" });
    assert.equal(f.render().modal.props.header, "Chat shortcuts");
    assert.equal(registry.chatShortcutHint("mention", true), "Option+2");
  } finally { f.close(); }
});

test("inactive external-agent headers cannot target retained native sessions", () => {
  const f = fixture("sidebar", { active: false });
  try {
    f.dom.window.confirm = () => assert.fail("native deletion confirmation must not open");
    const header = f.root.querySelector("#header");
    for (const [key, modifiers] of [["Backspace", { ctrlKey: true, shiftKey: true }], ["p", { ctrlKey: true, shiftKey: true }], ["m", { ctrlKey: true, shiftKey: true }], ["u", { ctrlKey: true }]]) {
      assert.equal(f.press(key, modifiers, header).defaultPrevented, false);
    }
    assert.deepEqual(f.actions, []);
    assert.deepEqual(f.pins(), []);
  } finally { f.close(); }
});

for (const surface of ["fullscreen", "sidebar", "floating"]) {
  test(`${surface}: send works as soon as the mention picker closes`, () => {
    const f = fixture(surface);
    const sends = () => f.actions.filter((action) => action === "send").length;
    try {
      f.context.mentionFlag = true;
      assert.equal(f.press("Enter", { ctrlKey: true }).defaultPrevented, true);
      assert.equal(sends(), 1);
      const picker = document.createElement("div");
      picker.id = "mentions";
      f.root.querySelector("[data-ai-chat-composer]").appendChild(picker);
      assert.equal(f.press("Enter", { ctrlKey: true }).defaultPrevented, false);
      assert.equal(sends(), 1);
      picker.remove();
      assert.equal(f.press("Enter", { ctrlKey: true }).defaultPrevented, true);
      assert.equal(sends(), 2);
    } finally { f.close(); }
  });
}

function dockedSurface(surface) {
  const element = document.createElement("section");
  element.setAttribute("data-ai-chat-surface", surface);
  element.innerHTML = '<div data-ai-chat-composer><div class="ProseMirror" contenteditable="true" tabindex="0"></div></div>';
  const composer = element.querySelector(".ProseMirror");
  composer.getClientRects = () => [{ width: 500, height: 40 }];
  document.body.append(element);
  return composer;
}

for (const [surface, opened] of [["fullscreen", "sidebar"], ["sidebar", "fullscreen"], ["floating", "fullscreen"]]) {
  test(`${surface}: the expand key hands the cursor to the composer of the ${opened} surface`, () => {
    let target;
    const f = fixture(surface, { swapSurface: () => { target = dockedSurface(opened); } });
    try {
      assert.equal(f.press("e", { ctrlKey: true, shiftKey: true }).defaultPrevented, true);
      assert.equal(document.activeElement === target, true);
      assert.equal(document.activeElement === f.composer, false);
    } finally { f.close(); }
  });
}

test("a late focus steal is taken back while the shortcut settles", () => {
  const f = fixture("fullscreen");
  try {
    chatComposerFocus.focusChatComposerAcrossSurfaces(f.root);
    const target = dockedSurface("sidebar");
    let frames = 0;
    const steal = () => {
      frames += 1;
      if (frames === 3) return document.getElementById("board").focus();
      requestAnimationFrame(steal);
    };
    requestAnimationFrame(steal);
    f.flush();
    assert.equal(document.activeElement === target, true);
  } finally { f.close(); }
});

test("a pointer press cancels the pending composer hand-over", () => {
  const f = fixture("fullscreen");
  try {
    dockedSurface("sidebar");
    chatComposerFocus.focusChatComposerAcrossSurfaces(f.root);
    const board = document.getElementById("board");
    board.focus();
    f.dom.window.dispatchEvent(new f.dom.window.Event("pointerdown"));
    f.flush();
    assert.equal(document.activeElement === board, true);
  } finally { f.close(); }
});
