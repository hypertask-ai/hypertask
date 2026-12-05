const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { JSDOM } = require("jsdom");
const { createJiti } = require("jiti");
const { renderToStaticMarkup } = require("react-dom/server");
const { loadModule: load, stubModule } = require("./helpers/loadModule.cjs");
const { loader, mount } = require("./helpers/htpr-7260-ui.cjs");

const root = path.resolve(__dirname, "..");
const noop = () => {};
const empty = () => null;
const tokens = (className) => new Set(String(className ?? "").split(/\s+/).filter(Boolean));
const purple = (className) => [...tokens(className)].some((token) => /purple/i.test(token));

function newBadgeRows() {
  const ui = mount();
  const loadUi = loader({
    "@/store": { currentProjectAtom: { value: { id: 15 } } },
    "@/lib/state": { useRecoilState: (atom) => React.useState(atom.value) },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "@/components/Common/CommonModalComponents": {
      ModalRowElementContainer: ({ children, className }) => React.createElement("div", { className }, children),
    },
    "@/utils/getCurrentUser": { getCurrentUserFromCookies: () => ({ id: 985 }) },
    "./MobileCommandIcon": { MobileCommandIcon: empty },
  });
  const CommandList = loadUi("src/components/Modals/commands/HTC/CommandList.tsx").default;
  ui.render(React.createElement(CommandList, {
    onClickHandler: noop,
    commandLists: [
      { key: "createTask", name: "New Task", keyboard: ["CTRL", "J"], isNew: true },
      { key: "search", name: "Search", keyboard: ["CTRL", "K"] },
    ],
    selectedCommand: null,
    handleMouseLeave: noop,
    handleMouseEnter: noop,
    commandRef: React.createRef(),
    groupIndex: 0,
  }));
  return ui;
}

test("command menu rows badge a new command with the neutral chip token, never purple", () => {
  const ui = newBadgeRows();
  try {
    const rows = [...ui.container.querySelectorAll("[data-command-key]")];
    assert.deepEqual(rows.map((row) => row.getAttribute("data-command-key")), ["createTask", "search"]);

    const badge = [...ui.container.querySelectorAll("span")].find((span) => span.textContent === "New");
    assert.ok(badge, "a command marked new renders the New badge");
    assert.ok(tokens(badge.className).has("bg-label-span"), `neutral badge background, got ${badge.className}`);
    assert.ok(tokens(badge.className).has("text-white-black"), `neutral badge text, got ${badge.className}`);
    assert.equal(purple(badge.className), false, `the New badge must not use purple, got ${badge.className}`);
    assert.equal(tokens(badge.className).has("text-white"), false, "white text on a neutral chip is unreadable");
    assert.equal([...ui.container.querySelectorAll("span")].filter((span) => span.textContent === "New").length, 1);
  } finally {
    ui.close();
  }
});

function palette(mobile) {
  const ui = mount();
  const box = ({ children, className }) => React.createElement("div", { className }, children);
  const atoms = {
    boardLayoutAtom: { value: "board" },
    calendarSettingsAtom: { value: { showWeekends: true } },
    frequentlyUsedHTCAton: { value: {} },
    currentProjectAtom: { value: { id: 15 } },
    tableTitleWrapAtom: {},
    showCommandsAtom: { value: {} },
  };
  const loadUi = loader({
    "@/store": atoms,
    "@/store/currentPageActions": { currentPageActionsAtom: {} },
    "@/lib/state": {
      useRecoilState: (atom) => React.useState(atom.value),
      useRecoilValue: (atom) => atom.value,
      useSetRecoilState: () => noop,
    },
    "@/hooks/useFlag": { useFlagLoaded: () => true, useFlag: () => false },
    "next/navigation": { useRouter: () => ({ push() {} }), usePathname: () => "/project-15" },
    "reactstrap": { ModalBody: box },
    "@/components/Common/CommonModalComponents": {
      ModalContainerCustom: ({ children, contentClassName }) => React.createElement("div", { className: contentClassName }, children),
      ModalHintBar: empty,
      ModalInput: () => React.createElement("input"),
      ModalRowElementContainer: box,
    },
    "@/utils/getCurrentUser": { getCurrentUserFromCookies: () => ({ id: 985 }) },
    "@/hooks/MultiPages/HTC/useHTC": {
      default: (all) => ({
        keyword: "",
        onKeyChange: noop,
        selectedCommand: null,
        filterCommands: all,
        hoveredGroup: 0,
        handleCommandSelect: noop,
        setHoveredGroupIndex: noop,
        setCurrentCommandIndex: noop,
        setSelectedCommand: noop,
      }),
    },
    "@/hooks/RecoilRoot/useHypertasksRecoilStates": { default: () => ({ resetShowCommands: noop }) },
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": {
      getActiveEmptySectionSettingFromProject: () => "Shown",
      getActiveStalenessFromProject: () => false,
    },
    "@/components/PageComponents/Interactive-Onboarding/Components/TutorialTip": { default: empty },
    "@/lib/contexts/TourContext": { useTourContext: () => ({ endTour: noop }) },
    "@/hooks/MultiPages/useGetAllProjectsMinimal": { useGetAllProjectsMinimal: () => ({ data: [] }) },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(mobile) },
    "@/components/Modals/Sheets": {
      MobileBottomSheet: ({ children, aboveSlot, bottomSlot }) => React.createElement("div", null, aboveSlot, children, bottomSlot),
    },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
    "../../Settings/SettingsScopeTabs": { SettingsScopeTabs: empty },
    "@/components/Common/Tooltip": { default: empty },
    "./ComposeTaskWriter": { default: empty },
    "./MobileCommandIcon": { MobileCommandIcon: empty },
  });
  const Commands = loadUi("src/components/Modals/commands/HTC/commands.tsx").default;
  ui.render(React.createElement(Commands, {
    isOpen: true,
    contextOptions: { context: "Kanban" },
    handleAction: noop,
  }));
  return ui;
}

test("desktop command modal uses 4px corners and keeps its scroll inside the list", () => {
  const ui = palette(false);
  try {
    assert.ok(ui.container.querySelector("[data-command-key]"), "the command rows render inside the modal");

    const classNames = [...ui.container.querySelectorAll("*")].map((node) => node.className ?? "");
    assert.ok(classNames.some((className) => tokens(className).has("rounded-[4px]")), "the menu frame uses 4px corners");
    for (const banned of ["rounded-[5px]", "rounded-[8px]"]) {
      assert.equal(classNames.some((className) => tokens(className).has(banned)), false, `no ${banned} corners in the command menu`);
    }

    const scroller = [...ui.container.querySelectorAll("div")].find((node) => tokens(node.className).has("max-h-[364px]"));
    assert.ok(scroller, "the desktop command list scrolls inside a bounded box");
    assert.ok(tokens(scroller.className).has("overscroll-contain"), `scroll stays inside the menu, got ${scroller.className}`);
    assert.ok(tokens(scroller.className).has("overflow-y-scroll"), `the list still scrolls, got ${scroller.className}`);
  } finally {
    ui.close();
  }
});

test("neither the desktop nor the phone command menu renders a purple class", () => {
  for (const mobile of [false, true]) {
    const ui = palette(mobile);
    try {
      assert.ok(ui.container.querySelector("[data-command-key]"), `the ${mobile ? "phone" : "desktop"} rows render`);
      const painted = [...ui.container.querySelectorAll("*")]
        .map((node) => node.className ?? "")
        .filter(purple);
      assert.deepEqual(painted, [], `${mobile ? "phone" : "desktop"} command menu keeps purple out`);
    } finally {
      ui.close();
    }
  }
});

test("phone sheet keeps its scroll inside the sheet instead of the page behind", () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://app.hypertask.ai/my-tasks" });
  const previous = ["window", "document", "navigator", "HTMLElement"].map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]);
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
  })) Object.defineProperty(global, key, { value, configurable: true, writable: true });
  try {
    const AppSheet = ({ children }) => React.createElement("div", null, children);
    const SheetScroller = ({ className, children }) => React.createElement("div", { className }, children);
    const { MobileBottomSheet } = load("src/components/Modals/Sheets/MobileBottomSheet.tsx", {
      react: React,
      "./AppSheet": { AppSheet, SheetScroller },
      "@/hooks/General/useMobileVisualViewport": {
        useMobileVisualViewport: () => ({ visibleHeight: 800, layoutHeight: 800, bottomInset: 0 }),
      },
      "@/utils/undoActions/helperFuncs": { cn: (...values) => values.filter(Boolean).join(" ") },
    });
    const markup = renderToStaticMarkup(React.createElement(MobileBottomSheet, { isOpen: true, onClose: noop }, "rows"));
    const sheet = new JSDOM(markup).window.document;
    const scroller = sheet.querySelector("div[class]");
    assert.ok(scroller, "the sheet renders a scroll area");
    assert.ok(tokens(scroller.className).has("overscroll-contain"), `phone scroll stays in the sheet, got ${scroller.className}`);
    assert.ok(tokens(scroller.className).has("overflow-y-auto"), `the sheet still scrolls, got ${scroller.className}`);
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
    dom.window.close();
  }
});

function phoneCommentBox(mode) {
  const context = {
    mode,
    isEditable: true,
    stack: [],
    id: "comment-input",
    handleFocus: noop,
    toggleExpansion: noop,
    handleKeydown: noop,
    handleCommentEscape: noop,
    isSelected: false,
    trigger: null,
    newCommentAttachments: [],
    getAttachments: noop,
    editor: { getText: () => "", getHTML: () => "", isFocused: false, isEmpty: false },
    handleCallback: noop,
    sendComment: noop,
    inbox: false,
    status: null,
    handleTaskOptions: noop,
    handleFileDrop: noop,
    droppedFiles: [],
    resetDropFiles: noop,
    discardDraft: noop,
    showDeleteComment: false,
    toggleAiTaskWriter: noop,
    shouldShowInlineDraftAi: false,
    closeInlineDraftAi: noop,
    aiProjectId: 15,
    aiTaskId: null,
    audioTiptapCallback: noop,
    toggleRecording: noop,
    isRecording: false,
  };
  const { default: TiptapMainContainer } = load("src/components/RTE/Components/TiptapMainContainer.tsx", {
    "@/lib/contexts/TaskDetail/TiptapProvider": { useTiptapGlobalContext: () => context },
    "@/hooks/useFlag": { useFlag: () => false },
    "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(true) },
    "@/styles/tiptap.module.scss": { default: {} },
    "./CreatedInfoTiptap": { default: empty },
    "./TiptapEditor": { default: empty },
    "@/components/Common/AttachmentsUpload": { default: empty },
    "@/components/Common/FileDragAndDrop": { default: ({ children }) => children },
    "./InlineDraftAiFloat": { default: empty },
    "lucide-react": { X: empty },
  });
  const markup = renderToStaticMarkup(React.createElement(TiptapMainContainer, {
    mobileEditOpen: true,
    mobileEditSaving: false,
    onCancelMobileEdit: noop,
  }));
  return new JSDOM(markup).window.document;
}

test("phone comment box keeps 4px corners on the description and comment wells", () => {
  for (const [mode, surface] of [["read-edit-description", "bg-comment-description"], ["read-edit-comments", "bg-newcomment-well"]]) {
    const doc = phoneCommentBox(mode);
    const well = [...doc.querySelectorAll("div")].find((node) => tokens(node.className).has(surface));
    assert.ok(well, `${mode} renders its well`);
    assert.ok(tokens(well.className).has("rounded-[4px]"), `${mode} well uses 4px corners, got ${well.className}`);
    for (const banned of ["rounded-[5px]", "rounded-[8px]"]) {
      assert.equal(tokens(well.className).has(banned), false, `${mode} well has no ${banned} corners`);
    }
  }
});

test("search Ask AI row label uses a neutral theme token", async (t) => {
  const dom = new JSDOM('<div id="root"></div>', { url: "https://example.test/search" });
  const previous = ["window", "document", "navigator", "HTMLElement", "IS_REACT_ACT_ENVIRONMENT", "fetch"].map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]);
  Object.assign(global, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async () => ({ ok: true, json: async () => ({ candidates: [] }) }),
  });
  Object.defineProperty(global, "navigator", { configurable: true, value: dom.window.navigator });
  dom.window.HTMLElement.prototype.attachEvent = () => {};
  dom.window.HTMLElement.prototype.detachEvent = () => {};
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  let reactRoot;
  try {
    stubModule(t, "src/hooks/useFlag.tsx", { useFlag: () => false });
    stubModule(t, "src/lib/configs/search.config.ts", { searchConfig: { elementIds: { input: { id: "search-input", placeholder: "Search" } } } });
    stubModule(t, "src/utils/undoActions/helperFuncs.ts", { cn: (...values) => values.filter(Boolean).join(" ") });
    const SearchChipsInput = createJiti(__filename, { alias: { "@": path.join(root, "src") }, interopDefault: true, jsx: true })(path.join(root, "src/app/search/SearchChipsInput.tsx")).default;
    const Harness = () => {
      const [value, onChange] = React.useState("");
      return React.createElement(SearchChipsInput, { value, onChange, onRun: noop, boardId: 15, inputRef: React.useRef(null), layoutEnabled: true });
    };
    reactRoot = require("react-dom/client").createRoot(document.getElementById("root"));
    await React.act(async () => reactRoot.render(React.createElement(Harness)));
    const input = document.getElementById("search-input");
    await React.act(async () => input.focus());
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(input, "is:");
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 230)); });
    const label = [...document.querySelectorAll('[role="option"] span')].find((span) => span.textContent === "Ask AI");
    assert.ok(label, "typing is: offers the Ask AI row");
    assert.equal(purple(label.className), false, `Ask AI must not use purple, got ${label.className}`);
    assert.ok(tokens(label.className).has("text-text-light-gray"), `Ask AI uses a neutral label token, got ${label.className}`);
  } finally {
    if (reactRoot) await React.act(async () => reactRoot.unmount());
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
    dom.window.close();
  }
});
