const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
const flagFiles = require("./helpers/flag-files.cjs");

test("the drag handle deferral registers as an Owner and QA improvement", () => {
  const definition = loadModule(
    "src/lib/flags/definitions/htpr-9932-defer-heavy-startup-chunks.ts",
  ).default;
  assert.equal(definition.key, "htpr-9932-defer-heavy-startup-chunks");
  assert.equal(definition.kind, "improvement");
  assert.equal(definition.defaultMode, "OWNER_AND_QA");
  assert.equal(definition.shippedOn, "2026-12-03");
  assert.equal(definition.releaseRisk.risk, "small");
  assert.ok(definition.releaseRisk.reason.length > 0);
  const keys = flagFiles.load("src/lib/flags/keys.ts");
  assert.equal(keys.HTPR_9932_DEFER_HEAVY_STARTUP_CHUNKS_FLAG, definition.key);
});

async function renderDescription({ deferChunks, mobile, isEditable }) {
  const dom = new JSDOM('<div id="root"></div>');
  const previous = {
    window: global.window,
    document: global.document,
    Element: global.Element,
    act: global.IS_REACT_ACT_ENVIRONMENT,
  };
  global.window = dom.window;
  global.document = dom.window.document;
  global.Element = dom.window.Element;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const work = { loads: 0, mounts: 0 };
  const dragHandleModule = {};
  Object.defineProperty(dragHandleModule, "default", {
    enumerable: true,
    get() {
      work.loads += 1;
      return () => {
        work.mounts += 1;
        return null;
      };
    },
  });
  const MobileViewContext = React.createContext(mobile);
  const TiptapEditor = loadModule(
    "src/components/RTE/Components/TiptapEditor.tsx",
    {
      "@/lib/contexts/TaskDetail/TiptapProvider": {
        useTiptapGlobalContext: () => ({
          mode: "read-edit-description",
          isEditable,
          editor: { isFocused: false, isEmpty: false },
          id: "description",
          toggleExpansion: () => {},
          toggleHighlightHandler: () => {},
        }),
      },
      "@/lib/contexts/mobileContext": { MobileViewContext },
      "@/styles/tiptap.module.scss": { default: {} },
      "./DragHandleTiptap": dragHandleModule,
      "@/hooks/useFlag": { useFlag: () => deferChunks },
      "@/lib/flags/keys": {
        HTPR_9932_DEFER_HEAVY_STARTUP_CHUNKS_FLAG:
          "htpr-9932-defer-heavy-startup-chunks",
      },
      "@tiptap/react": {
        EditorContent: () =>
          React.createElement("p", null, "Description text"),
      },
    },
  ).default;
  const loadsOnImport = work.loads;
  function Host() {
    return React.createElement(
      MobileViewContext.Provider,
      { value: mobile },
      React.createElement(TiptapEditor),
    );
  }
  const container = createRoot(document.getElementById("root"));
  try {
    await React.act(async () => {
      container.render(React.createElement(Host));
    });
    await React.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return {
      loadsOnImport,
      loads: work.loads,
      mounts: work.mounts,
      text: document.querySelector("p")?.textContent ?? "",
    };
  } finally {
    await React.act(async () => container.unmount());
    dom.window.close();
    Object.assign(global, {
      window: previous.window,
      document: previous.document,
      Element: previous.Element,
    });
    global.IS_REACT_ACT_ENVIRONMENT = previous.act;
  }
}

test("the editor drag handle stays in its own chunk until a desktop editor needs it", async () => {
  const phone = await renderDescription({
    deferChunks: true,
    mobile: true,
    isEditable: true,
  });
  assert.deepEqual([phone.loadsOnImport, phone.loads, phone.mounts], [0, 0, 0]);
  assert.equal(phone.text, "Description text");

  const readOnly = await renderDescription({
    deferChunks: true,
    mobile: false,
    isEditable: false,
  });
  assert.deepEqual([readOnly.loadsOnImport, readOnly.loads, readOnly.mounts], [0, 0, 0]);

  const editing = await renderDescription({
    deferChunks: true,
    mobile: false,
    isEditable: true,
  });
  assert.equal(editing.loadsOnImport, 0);
  assert.deepEqual([editing.loads, editing.mounts], [1, 1]);
});

test("with the flag off the editor still mounts the drag handle for editing", async () => {
  const editing = await renderDescription({
    deferChunks: false,
    mobile: false,
    isEditable: true,
  });
  assert.deepEqual([editing.loads, editing.mounts], [1, 1]);
});
