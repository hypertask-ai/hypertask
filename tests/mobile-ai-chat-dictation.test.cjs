const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { act } = React;
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");

const root = path.resolve(__dirname, "..");
const jiti = require("jiti")(
  path.join(root, "tests/mobile-ai-chat-dictation.test.cjs"),
  {
    interopDefault: true,
    jsx: true,
    alias: { "@": path.join(root, "src") },
  },
);
const { mobileMicPresentation } = jiti(
  path.join(
    root,
    "src/components/RTE/Components/mobileAudioButtonPresentation.ts",
  ),
);
const originalCache = new Map(Object.entries(require.cache));
const TestChatContext = React.createContext(undefined);
let pathname = "/project";

const stubModule = (filename, exports) => {
  require.cache[filename] = {
    id: filename,
    filename,
    loaded: true,
    exports,
  };
};
const stubSourceModule = (relativePath, exports) =>
  stubModule(path.join(root, relativePath), exports);

const stubEditor = {
  isEmpty: false,
  getText: () => "Reply",
  isFocused: false,
  commands: {
    focus: () => {},
    setContent: () => {},
    clearContent: () => {},
  },
  state: { selection: { from: 1 }, doc: { textBetween: () => "Reply" } },
};
stubModule(require.resolve("@tiptap/react"), {
  EditorContent: () => React.createElement("div", { "data-editor": true }),
  useEditor: () => stubEditor,
  useEditorState: ({ editor, selector }) => selector({ editor }),
});
stubModule(require.resolve("@tiptap/starter-kit"), {
  default: { configure: () => ({}) },
});
stubModule(require.resolve("@tiptap/extension-placeholder"), {
  default: { configure: () => ({}) },
});
stubModule(require.resolve("next/navigation"), {
  usePathname: () => pathname,
});
stubSourceModule("src/components/Global/ModelSelectorDropdown.tsx", {
  default: ({ mobileQuickPicker }) =>
    React.createElement("button", {
      "data-control": "model",
      "data-mobile-quick-picker": mobileQuickPicker ? "true" : undefined,
    }),
});
stubSourceModule("src/components/Common/Tooltip.tsx", {
  default: () => null,
});
stubSourceModule("src/components/Modals/OptionPicker/index.tsx", { default: () => null });
stubModule(require.resolve("react-hot-toast"), {
  default: { error: () => {} },
});
stubSourceModule("src/lib/configs/aiTaskWriter.config.ts", {
  aiTaskWriterConfig: {
    fontSizes: { moderateIcon: 18 },
    shortcutsAndTooltips: {
      ai_chat: {
        attachment_button: () => ({}),
        cancel_stream_button: {},
        send_button: {},
      },
    },
  },
});
stubSourceModule(
  "src/lib/contexts/Multipages/AI_Agent/AI_Agent_Chat_Context.tsx",
  {
    useAiChatContext: () => React.useContext(TestChatContext),
    useComposerChatContext: () => React.useContext(TestChatContext),
  },
);
stubSourceModule(
  "src/components/Common/AttachmentsUpload/ImageGalleryView.tsx",
  { default: () => null },
);
stubSourceModule("src/lib/contexts/deviceContext.tsx", {
  useDeviceContext: () => false,
});
stubSourceModule("src/lib/state.tsx", {
  useRecoilState: () => [null, () => {}],
  useRecoilValue: () => null,
});
stubSourceModule("src/store/index.ts", {
  currentProjectAtom: {},
  currentUserAtom: {},
  dockedChatScopeAtom: {},
  inViewObjectAtom: {},
  recentChatBoardIdsAtom: {},
});
stubSourceModule("src/hooks/MultiPages/useGetAllTeamsMinimal.ts", {
  useGetAllTeamsMinimal: () => ({ data: [] }),
});
stubSourceModule("src/hooks/useFlag.tsx", {
  useFlag: (key) => key === "htpr-9670-phone-chat-field-mic",
});
stubSourceModule("src/utils/aiChat/sortBoardsByRecent.ts", {
  sortBoardsByRecent: (teams) => teams,
});
stubSourceModule("src/styles/tiptap.module.scss", {
  aiChatInput: "ai-chat-input",
  editorContainer: "editor-container",
});

const { MobileViewContext } = jiti(
  path.join(root, "src/lib/contexts/mobileContext.tsx"),
);
const { AudioButton: RealAudioButton } = jiti(
  path.join(root, "src/components/RTE/Components/AudioButton.tsx"),
);
stubSourceModule("src/components/RTE/Components/AudioButton.tsx", {
  default: ({
    id,
    wrapperClassName,
    visualizerClassName,
    globalRecording,
    hasText,
    onProcessingChange,
  }) =>
    React.createElement("button", {
      className: ["audio-recorder", wrapperClassName, visualizerClassName]
        .filter(Boolean)
        .join(" "),
      id,
      "data-control": "recorder",
      "data-recorder-id": id,
      "data-global-recording": String(globalRecording),
      "data-has-text": String(hasText),
      onClick: () => onProcessingChange?.(true),
    }),
});
const { AI_Tiptap_Container } = jiti(
  path.join(root, "src/components/AI_CHAT/AI_Tiptap_Container.tsx"),
);

for (const filename of Object.keys(require.cache)) {
  if (!originalCache.has(filename)) delete require.cache[filename];
}
for (const [filename, cachedModule] of originalCache) {
  require.cache[filename] = cachedModule;
}

const chatContextValue = (isRecording, isEmpty = true, overrides = {}) => ({
  tiptapKeydown: () => {},
  editor: { isEmpty },
  isTyping: false,
  isRecording,
  queuedMessages: [],
  removeQueuedMessage: () => {},
  isByokBlocked: false,
  dropDownButtonAICallback: () => {},
  currentAiOption: {},
  displayAiOptions: [],
  contextList: [],
  handleSendMessage: async () => {},
  handleRemoveContext: () => {},
  handleAddContext: () => {},
  showScrollUpIndicator: false,
  scrollMessagesToBottom: () => {},
  handleCancelStream: async () => {},
  audioTiptapCallback: () => {},
  toggleRecording: () => {},
  handleAttachmentClick: () => {},
  handleFileUpload: async () => {},
  fileInputRef: { current: null },
  fileItems: [],
  removeFile: () => {},
  ...overrides,
});

const renderComposer = (
  isRecording,
  isEmpty = true,
  overrides = {},
  isMobile = true,
) =>
  React.createElement(
    MobileViewContext.Provider,
    { value: isMobile },
    React.createElement(
      TestChatContext.Provider,
      { value: chatContextValue(isRecording, isEmpty, overrides) },
      React.createElement(AI_Tiptap_Container),
    ),
  );

test("mobile AI chat uses the 48 by 44 inverted mic and demotes it once text exists", () => {
  const base = {
    isMobileCreateComment: false,
    isMobileTaskWriter: false,
    isMobileNewTask: false,
    isMobileAiChat: true,
    isProcessing: false,
  };
  const empty = mobileMicPresentation(base);
  assert.equal(empty.prominent, true);
  assert.match(empty.className, /h-11 w-12/);
  assert.match(empty.className, /rounded-\[4px\]/);
  assert.match(empty.className, /bg-white-black/);
  assert.match(empty.className, /text-white-black-inverted/);

  const typed = mobileMicPresentation({ ...base, hasText: true });
  assert.equal(typed.prominent, true);
  assert.match(typed.className, /h-11 w-11/);
  assert.match(typed.className, /text-icon-dark-gray/);
  assert.doesNotMatch(typed.className, /bg-white-black/);

  const recording = mobileMicPresentation({
    ...base,
    globalRecording: true,
  });
  assert.equal(recording.prominent, false);

  const processing = mobileMicPresentation({
    ...base,
    isProcessing: true,
  });
  assert.equal(processing.className, "h-11 w-12 justify-center rounded-[4px]");
});

test("real mobile microphones apply each composer presentation state", async () => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", {
    url: "https://app.hypertask.ai/chat",
  });
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousLocalStorage = global.localStorage;
  const previousActEnvironment = global.IS_REACT_ACT_ENVIRONMENT;
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.IS_REACT_ACT_ENVIRONMENT = true;

  const container = document.getElementById("root");
  const reactRoot = createRoot(container);
  const renderMic = (id, hasText, globalRecording = false) =>
    React.createElement(
      MobileViewContext.Provider,
      { value: true },
      React.createElement(RealAudioButton, {
        callbackHandler: () => {},
        editor: null,
        globalRecording,
        hasText,
        id,
        toggleRecording: () => {},
      }),
    );
  const modes = [
    "create-comment-audio-button",
    "ai-writer-audio-button",
    "create-task-modal-audio-button",
    "ai-chat-audio-button",
    "ai-chat-audio-button-instance",
  ];

  try {
    for (const id of modes) {
      await act(async () => reactRoot.render(renderMic(id, false)));
      const mic = container.querySelector(`#${id}`);
      assert.ok(mic);
      assert.match(mic.className, /h-11 w-12/);
      assert.match(mic.className, /rounded-\[4px\]/);
      assert.match(mic.className, /bg-white-black/);

      await act(async () => reactRoot.render(renderMic(id, true)));
      assert.match(mic.className, /text-icon-dark-gray/);
      assert.doesNotMatch(mic.className, /bg-white-black/);
    }

    await act(async () =>
      reactRoot.render(renderMic("ai-chat-audio-button", true, true)),
    );
    const recordingMic = container.querySelector("#ai-chat-audio-button");
    assert.match(recordingMic.className, /h-\[32px\]/);
    assert.doesNotMatch(recordingMic.className, /h-11 w-11/);
  } finally {
    pathname = "/project";
    await act(async () => reactRoot.unmount());
    dom.window.close();
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
    if (previousLocalStorage === undefined) delete global.localStorage;
    else global.localStorage = previousLocalStorage;
    if (previousActEnvironment === undefined) {
      delete global.IS_REACT_ACT_ENVIRONMENT;
    } else {
      global.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    }
  }
});

test("mobile composer follows live recording state without remounting recorder", async () => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>");
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousReact = global.React;
  const previousActEnvironment = global.IS_REACT_ACT_ENVIRONMENT;
  global.window = dom.window;
  global.document = dom.window.document;
  global.React = React;
  global.IS_REACT_ACT_ENVIRONMENT = true;

  const container = document.getElementById("root");
  const reactRoot = createRoot(container);

  try {
    pathname = "/chat";
    await act(async () => reactRoot.render(renderComposer(false, true)));
    assert.ok(container.querySelector("[data-ai-chat-mobile-context-row]"));
    assert.equal(
      container.querySelector("[data-ai-chat-mobile-scope]"),
      null,
      "standalone chat must not show project scope",
    );
    assert.ok(container.querySelector('[data-control="recorder"]'));
    assert.ok(container.querySelector("[data-ai-chat-mobile-overflow]"));

    pathname = "/project";
    let screenshotUploads = 0;
    await act(async () =>
      reactRoot.render(
        renderComposer(false, true, {
          contextList: [{ type: "project", name: "Hypertask" }],
          handleFileUpload: async () => {
            screenshotUploads += 1;
          },
        }),
      ),
    );
    const recorderBefore = container.querySelector('[data-control="recorder"]');
    const overflow = container.querySelector("[data-ai-chat-mobile-overflow]");
    assert.ok(recorderBefore);
    assert.ok(overflow);
    assert.equal(recorderBefore.dataset.hasText, "false");
    assert.equal(recorderBefore.dataset.globalRecording, "false");
    assert.match(recorderBefore.className, /shrink-0/);
    const fieldRow = container.querySelector("[data-ai-chat-field-row]");
    assert.ok(fieldRow, "the phone Message field owns a row that holds its mic");
    assert.strictEqual(recorderBefore.parentElement, fieldRow);
    assert.strictEqual(
      recorderBefore.previousElementSibling,
      container.querySelector("#ai-chat-tiptap-editor"),
      "the mic sits after the Message field it dictates into",
    );
    assert.equal(
      container.querySelector("[data-ai-chat-leading-controls]"),
      null,
      "mobile must not mount the desktop model and scope controls",
    );
    const contextRow = container.querySelector(
      "[data-ai-chat-mobile-context-row]",
    );
    const contextScroll = container.querySelector(
      "[data-ai-chat-mobile-context-scroll]",
    );
    const scopeControl = container.querySelector("[data-ai-chat-mobile-scope]");
    assert.ok(contextRow);
    assert.ok(contextScroll);
    assert.ok(scopeControl);
    assert.strictEqual(scopeControl.parentElement, contextRow);
    assert.doesNotMatch(contextRow.className, /overflow-/);
    assert.match(contextScroll.className, /overflow-x-auto/);

    const composer = container.querySelector("[data-ai-chat-composer]");
    assert.match(composer.className, /!rounded-\[4px\]/);
    assert.doesNotMatch(composer.className, /!rounded-\[22px\]/);
    assert.doesNotMatch(composer.className, /!rounded-lg/);
    assert.match(composer.className, /bg-ai-tiptap/);
    assert.match(composer.className, /border-0/);

    const scopeButton = scopeControl.querySelector("button");
    assert.match(scopeButton.className, /h-11/);
    assert.match(scopeButton.className, /rounded-\[4px\]/);
    assert.doesNotMatch(scopeButton.className, /rounded-full/);

    const contextBubble = container.querySelector(
      '[aria-label="Remove Hypertask from context"]',
    );
    assert.ok(contextBubble);
    assert.match(contextBubble.className, /h-11/);
    assert.match(contextBubble.className, /rounded-\[4px\]/);
    assert.doesNotMatch(contextBubble.className, /rounded-full/);

    const addContext = container.querySelector(
      "[data-ai-chat-mobile-add-context]",
    );
    assert.ok(addContext);
    assert.match(addContext.className, /h-11/);
    assert.match(addContext.className, /rounded-\[4px\]/);
    assert.doesNotMatch(addContext.className, /rounded-full/);
    assert.equal(overflow.hidden, false);
    const mobileModelControl = container.querySelector(
      "[data-ai-chat-mobile-model-control]",
    );
    assert.ok(mobileModelControl);
    assert.equal(mobileModelControl.hidden, false);
    assert.equal(
      mobileModelControl.querySelector("[data-mobile-quick-picker]")?.dataset
        .mobileQuickPicker,
      "true",
    );
    assert.strictEqual(
      overflow.nextElementSibling,
      mobileModelControl,
      "the model gauge belongs immediately after Plus",
    );
    assert.equal(
      mobileModelControl.nextElementSibling,
      container.querySelector("[data-ai-chat-stream-control]"),
      "the action row skips the mic once it lives in the field row",
    );
    assert.equal(
      container
        .querySelector("[data-ai-chat-recorder-row]")
        .querySelector('[data-control="recorder"]'),
      null,
      "the mic must not be mounted twice",
    );
    const overflowActions = overflow
      .querySelector('[role="group"]')
      .querySelectorAll("button");
    assert.equal(
      overflowActions.length,
      3,
      "attachment, context, and screenshot controls belong inside the + overflow",
    );
    const moreActions = overflow.querySelector("summary");
    assert.match(
      moreActions.className,
      /h-11 w-11/,
      "the + trigger must keep a 44px touch target",
    );
    assert.match(moreActions.className, /rounded-sm/);
    assert.doesNotMatch(moreActions.className, /rounded-full/);
    const screenshotInput = container.querySelector(
      "#ai-chat-screenshot-upload",
    );
    assert.equal(
      screenshotInput.accept,
      "image/png,image/jpeg,image/webp",
    );
    Object.defineProperty(screenshotInput, "files", {
      configurable: true,
      value: [new dom.window.File(["gif"], "not-a-screenshot.gif", { type: "image/gif" })],
    });
    await act(async () =>
      screenshotInput.dispatchEvent(new dom.window.Event("change", { bubbles: true })),
    );
    assert.equal(screenshotUploads, 0, "unsupported image types must be rejected");
    Object.defineProperty(screenshotInput, "files", {
      configurable: true,
      value: [new dom.window.File(["png"], "screenshot.png", { type: "image/png" })],
    });
    await act(async () =>
      screenshotInput.dispatchEvent(new dom.window.Event("change", { bubbles: true })),
    );
    assert.equal(screenshotUploads, 1, "supported screenshots use the existing draft path");
    overflow.open = true;
    await act(async () => overflowActions[0].click());
    assert.equal(overflow.open, false, "an action must close the overflow");

    overflow.open = true;
    document.body.dispatchEvent(
      new dom.window.Event("pointerdown", { bubbles: true }),
    );
    assert.equal(overflow.open, false, "an outside tap must close the overflow");

    overflow.open = true;
    document.dispatchEvent(
      new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    assert.equal(overflow.open, false, "Escape must close the overflow");
    assert.equal(container.querySelector("[data-ai-chat-primary-send]"), null);

    await act(async () => reactRoot.render(renderComposer(false, false)));
    const recorderWithText = container.querySelector('[data-control="recorder"]');
    assert.strictEqual(
      recorderWithText,
      recorderBefore,
      "typing must move, not remount, the recorder",
    );
    assert.equal(recorderWithText.dataset.hasText, "true");
    assert.equal(recorderWithText.dataset.globalRecording, "false");
    assert.match(recorderWithText.className, /shrink-0/);
    const primarySend = container.querySelector(
      "[data-ai-chat-primary-send] button",
    );
    assert.ok(primarySend);
    assert.match(primarySend.className, /h-11 px-3/);
    assert.match(primarySend.className, /rounded-\[4px\]/);
    assert.doesNotMatch(primarySend.className, /rounded-full/);
    assert.match(primarySend.className, /bg-shadcn-primary/);
    assert.equal(primarySend.textContent, "Send");

    overflow.open = true;
    await act(async () => reactRoot.render(renderComposer(true, false)));
    assert.equal(overflow.open, false, "dictation must close the overflow");
    const recorderAfter = container.querySelector('[data-control="recorder"]');
    assert.strictEqual(
      recorderAfter,
      recorderBefore,
      "recording state must not remount the recorder",
    );
    assert.equal(recorderAfter.dataset.globalRecording, "true");
    assert.equal(
      container.querySelector("[data-ai-chat-leading-controls]"),
      null,
    );
    assert.equal(
      container.querySelector("[data-ai-chat-mobile-overflow]").hidden,
      true,
    );
    assert.equal(
      container.querySelector("[data-ai-chat-mobile-model-control]").hidden,
      true,
    );
    assert.equal(container.querySelector("[data-ai-chat-primary-send]"), null);
    assert.strictEqual(
      recorderAfter.parentElement,
      container.querySelector("[data-ai-chat-field-row]"),
      "recording keeps the mic in the field row",
    );
    assert.match(
      container.querySelector("#ai-chat-tiptap-editor").className,
      /hidden/,
      "the recording row takes the field row while dictating",
    );
    assert.match(recorderAfter.className, /min-w-0 flex-1/);
    assert.match(recorderAfter.className, /!mb-0 min-w-0 w-full/);

    await act(async () => reactRoot.render(renderComposer(false, false)));
    await act(async () => recorderAfter.click());
    assert.strictEqual(
      container.querySelector('[data-control="recorder"]'),
      recorderBefore,
      "transcription state must not remount the recorder",
    );
    assert.equal(
      container.querySelector("[data-ai-chat-leading-controls]"),
      null,
    );

    await act(async () =>
      reactRoot.render(renderComposer(false, true, {}, false)),
    );
    const desktopComposer = container.querySelector("[data-ai-chat-composer]");
    assert.match(desktopComposer.className, /!rounded-\[4px\]/);
    assert.match(desktopComposer.className, /\bp-2\b/);
    assert.doesNotMatch(desktopComposer.className, /\bpx-3\b/);
    assert.equal(
      container.querySelector("[data-ai-chat-mobile-model-control]"),
      null,
    );
    assert.equal(container.querySelectorAll('[data-control="model"]').length, 1);
    assert.equal(
      container.querySelector('[data-control="model"]').dataset.mobileQuickPicker,
      undefined,
    );
  } finally {
    pathname = "/project";
    await act(async () => reactRoot.unmount());
    dom.window.close();
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
    if (previousReact === undefined) delete global.React;
    else global.React = previousReact;
    if (previousActEnvironment === undefined) {
      delete global.IS_REACT_ACT_ENVIRONMENT;
    } else {
      global.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    }
  }
});

test("the phone Message field carries the reused dictation mic and desktop keeps its action row", async () => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", {
    url: "https://app.hypertask.ai/chat",
  });
  const keys = ["window", "document", "React", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = new Map(
    keys.map((key) => [key, { exists: Object.hasOwn(global, key), value: global[key] }]),
  );
  Object.assign(global, {
    window: dom.window,
    document: dom.window.document,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const container = document.getElementById("root");
  const reactRoot = createRoot(container);

  try {
    pathname = "/chat";
    await act(async () => reactRoot.render(renderComposer(false, true)));
    const messageField = container.querySelector("#ai-chat-tiptap-editor");
    const fieldRow = container.querySelector("[data-ai-chat-field-row]");
    const fieldMic = fieldRow?.querySelector('[data-control="recorder"]');
    assert.ok(fieldRow, "the phone Message field renders a field row");
    assert.ok(fieldMic, "the phone Message field row holds the dictation mic");
    assert.strictEqual(fieldMic.previousElementSibling, messageField);
    assert.strictEqual(
      fieldRow.lastElementChild,
      fieldMic,
      "the mic is the right-bound control of the field row",
    );

    await act(async () =>
      reactRoot.render(renderComposer(false, true, {}, false)),
    );
    assert.equal(
      container.querySelector("[data-ai-chat-field-row]"),
      null,
      "desktop keeps its own composer layout",
    );
    assert.ok(
      container
        .querySelector("[data-ai-chat-recorder-row]")
        .querySelector('[data-control="recorder"]'),
      "desktop keeps the mic in the action row",
    );
  } finally {
    pathname = "/project";
    await act(async () => reactRoot.unmount());
    dom.window.close();
    for (const [key, saved] of previous) {
      if (saved.exists) global[key] = saved.value;
      else delete global[key];
    }
  }
});

test("controlled Agent Chat mode uses the real mobile AI composer frame", async () => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", {
    url: "https://app.hypertask.ai/agents/chat?agent=cursor-dev",
  });
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousReact = global.React;
  const previousActEnvironment = global.IS_REACT_ACT_ENVIRONMENT;
  global.window = dom.window;
  global.document = dom.window.document;
  global.React = React;
  global.IS_REACT_ACT_ENVIRONMENT = true;

  const container = document.getElementById("root");
  const reactRoot = createRoot(container);
  let sent = false;
  const controlledComposer = {
    value: "Reply",
    inputRef: React.createRef(),
    onChange: () => {},
    onKeyDown: () => {},
    placeholder: "Message Cursor Dev",
    ariaLabel: "Message Cursor Dev",
    isRecording: false,
    isProcessing: false,
    onRecordingChange: () => {},
    onProcessingChange: () => {},
    onDictation: () => {},
    dictationDisabled: false,
    projectId: 15,
    sendDisabled: false,
    queueMode: false,
    onSend: () => {
      sent = true;
    },
  };

  try {
    pathname = "/agents/chat";
    await act(async () =>
      reactRoot.render(
        React.createElement(
          MobileViewContext.Provider,
          { value: true },
          React.createElement(
            TestChatContext.Provider,
            { value: chatContextValue(false) },
            React.createElement(AI_Tiptap_Container, { controlledComposer }),
          ),
        ),
      ),
    );

    assert.ok(container.querySelector("[data-agent-chat-ai-composer]"));
    assert.equal(container.querySelector("textarea").value, "Reply");
    assert.match(
      container.querySelector('[data-control="recorder"]').dataset.recorderId,
      /^ai-chat-audio-button-/,
    );
    assert.equal(container.querySelector("[data-ai-chat-mobile-overflow]"), null);
    await act(async () =>
      container.querySelector('button[aria-label="Send"]').click(),
    );
    assert.equal(sent, true);
  } finally {
    pathname = "/project";
    await act(async () => reactRoot.unmount());
    dom.window.close();
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
    if (previousReact === undefined) delete global.React;
    else global.React = previousReact;
    if (previousActEnvironment === undefined) {
      delete global.IS_REACT_ACT_ENVIRONMENT;
    } else {
      global.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    }
  }
});

test("controlled Agent Chat TipTap mode uses EditorContent instead of a textarea", async () => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", {
    url: "https://app.hypertask.ai/agents/chat?agent=cursor-dev",
  });
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousReact = global.React;
  const previousActEnvironment = global.IS_REACT_ACT_ENVIRONMENT;
  global.window = dom.window;
  global.document = dom.window.document;
  global.React = React;
  global.IS_REACT_ACT_ENVIRONMENT = true;

  const container = document.getElementById("root");
  const reactRoot = createRoot(container);
  const controlledComposer = {
    value: "Reply",
    inputRef: React.createRef(),
    useTiptapEditor: true,
    onChange: () => {},
    onKeyDown: () => {},
    placeholder: "Message Cursor Dev",
    ariaLabel: "Message Cursor Dev",
    isRecording: false,
    isProcessing: false,
    onRecordingChange: () => {},
    onProcessingChange: () => {},
    onDictation: () => {},
    dictationDisabled: false,
    projectId: 15,
    sendDisabled: false,
    queueMode: false,
    onSend: () => {},
  };

  try {
    pathname = "/agents/chat";
    await act(async () =>
      reactRoot.render(
        React.createElement(
          MobileViewContext.Provider,
          { value: true },
          React.createElement(
            TestChatContext.Provider,
            { value: chatContextValue(false) },
            React.createElement(AI_Tiptap_Container, { controlledComposer }),
          ),
        ),
      ),
    );

    assert.ok(container.querySelector("[data-agent-chat-ai-composer]"));
    assert.ok(container.querySelector("[data-editor]"));
    assert.equal(container.querySelector("textarea"), null);
  } finally {
    pathname = "/project";
    await act(async () => reactRoot.unmount());
    dom.window.close();
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
    if (previousReact === undefined) delete global.React;
    else global.React = previousReact;
    if (previousActEnvironment === undefined) {
      delete global.IS_REACT_ACT_ENVIRONMENT;
    } else {
      global.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    }
  }
});

test("retained composers route dictation only to the active root and keep recorder ids unique", async () => {
  const dom = new JSDOM("<!doctype html><button id='outside'>Board</button><div id='root'></div>");
  const keys = ["window", "document", "React", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = new Map(keys.map((key) => [key, { exists: Object.hasOwn(global, key), value: global[key] }]));
  Object.assign(global, { window: dom.window, document: dom.window.document, React, IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.getElementById("root");
  const reactRoot = createRoot(container);
  const controlledComposer = {
    value: "Reply", inputRef: React.createRef(), onChange: () => {}, onKeyDown: () => {},
    placeholder: "Message Agent", ariaLabel: "Message Agent", isRecording: false, isProcessing: false,
    onRecordingChange: () => {}, onProcessingChange: () => {}, onDictation: () => {},
    sendDisabled: false, onSend: () => {},
  };
  const render = (agentActive, disabled = false, mobile = false) => React.createElement(
    MobileViewContext.Provider, { value: mobile },
    React.createElement(TestChatContext.Provider, { value: chatContextValue(false) },
      React.createElement("div", { hidden: agentActive }, React.createElement(AI_Tiptap_Container, { active: !agentActive, disabled })),
      React.createElement("div", { hidden: !agentActive }, React.createElement(AI_Tiptap_Container, { controlledComposer, active: agentActive, disabled })),
    ),
  );
  const shortcut = (target = document.getElementById("outside")) => {
    target.focus();
    target.dispatchEvent(new dom.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ctrlKey: true, shiftKey: true, key: "D", keyCode: 68 }));
  };
  try {
    await act(async () => reactRoot.render(render(true)));
    const recorders = [...container.querySelectorAll('[data-control="recorder"]')];
    assert.equal(recorders.length, 2);
    assert.equal(new Set(recorders.map((node) => node.id)).size, 2);
    const clicks = [0, 0];
    recorders.forEach((node, index) => node.addEventListener("click", () => { clicks[index]++; }));
    await act(async () => shortcut());
    assert.deepEqual(clicks, [0, 1], "board focus must dictate into the visible agent, not hidden general chat");
    await act(async () => shortcut(container.querySelector("textarea")));
    assert.deepEqual(clicks, [0, 2], "agent editor focus must resolve its own recorder exactly once");
    await act(async () => reactRoot.render(render(false)));
    await act(async () => shortcut());
    assert.deepEqual(clicks, [1, 2], "returning to general chat must disable the retained agent listener");
    await act(async () => reactRoot.render(render(false, true)));
    await act(async () => shortcut());
    assert.deepEqual(clicks, [1, 2], "disabled composers must not handle dictation");
    await act(async () => reactRoot.render(render(true, false, true)));
    await act(async () => shortcut());
    assert.deepEqual(clicks, [1, 2], "mobile must not register desktop shortcuts");
    await act(async () => reactRoot.render(React.createElement(MobileViewContext.Provider, { value: false },
      React.createElement(TestChatContext.Provider, { value: chatContextValue(false) }, React.createElement(AI_Tiptap_Container)))));
    const legacy = container.querySelector('[data-control="recorder"]');
    let legacyClicks = 0;
    legacy.addEventListener("click", () => { legacyClicks++; });
    await act(async () => shortcut());
    assert.equal(legacyClicks, 1, "the default single composer keeps its existing shortcut");
    await act(async () => reactRoot.unmount());
    await act(async () => shortcut());
    assert.equal(legacyClicks, 1, "unmount removes listeners");
  } finally {
    if (container.firstChild) await act(async () => reactRoot.unmount());
    dom.window.close();
    for (const [key, saved] of previous) {
      if (saved.exists) global[key] = saved.value;
      else delete global[key];
    }
  }
});
