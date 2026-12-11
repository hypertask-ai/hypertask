const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const load = (relativePath, mocks) => loadModule(relativePath, mocks);

async function withBoard({ apple = false, flags = {}, commandCenter = false }, check) {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "https://app.hypertask.ai/project/15" });
  const names = ["window", "document", "navigator", "HTMLElement", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  for (const name of names) {
    Object.defineProperty(global, name, { configurable: true, value: name === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[name] });
  }
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const createCalls = [];
  const paletteCalls = [];
  const showCommandsAtom = {};
  const mocks = {
    "@/hooks/useFlag": {
      useFlag: (key) => flags[key] === true,
      useFlagLoaded: (key) => Object.hasOwn(flags, key),
      useFlagReady: () => true,
    },
    "@/lib/state": {
      useRecoilState: () => React.useState(null),
      useSetRecoilState: (atom) => atom === showCommandsAtom ? (value) => paletteCalls.push(value) : () => {},
    },
    "@/store": { activeItemAtom: {}, currentProjectAtom: {}, showCommandsAtom },
    "jotai": { useStore: () => ({ get: () => null }) },
    "next/navigation": { useRouter: () => ({ refresh: () => assert.fail("must not refresh") }) },
    "../MultiPages/useAddDeleteTaskInBoards": { default: () => ({ createItem: () => assert.fail("must not submit") }) },
    "../RecoilRoot/useHypertasksRecoilStates": { default: () => ({ toggleCreateTaskGlobally: (...args) => createCalls.push(args) }) },
    "@/lib/constants": { default: {} },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => apple },
    "@/utils/helperFunctions/helperFunctions": { returnIfModalOrInputActive: () => document.activeElement?.tagName === "INPUT" },
    "@/lib/constants/keyboard-handler": { KeyCodes: { J: 74, C: 67 } },
    "../MultiPages/Route/useHypertasksNavigate": { default: () => ({ navigate: () => {} }) },
    "@/lib/httpClient": { postJson: () => assert.fail("must not write") },
    "@/models/enums": { CommandMode: { Command: 0 } },
  };
  const useSections = load("src/hooks/Homepage/useSections.ts", mocks).default;
  const { useCommandCenterShortcut } = load("src/hooks/General/useCommandCenterShortcut.ts", {
    ...mocks,
    "@/lib/constants/commandCenterShortcut": load("src/lib/constants/commandCenterShortcut.ts", {}),
  });
  const items = [];
  const toggleCommands = () => assert.fail("Ctrl+J must not toggle search");
  function Harness() {
    useCommandCenterShortcut(commandCenter ? 985 : null, apple, "/project/15", false, false, toggleCommands);
    const section = useSections({ items, active: true, index: 0, title: "Bugs", sectionId: 1, projectId: 15 });
    return React.createElement("div", { id: "section", ref: section.sectionRef, tabIndex: 0 });
  }
  const reactRoot = require("react-dom/client").createRoot(document.getElementById("root"));
  const render = () => React.act(async () => reactRoot.render(React.createElement(Harness)));
  try {
    await render();
    const press = async (extra = {}) => {
      const event = new dom.window.KeyboardEvent("keydown", {
        key: "j", code: "KeyJ", keyCode: 74, ctrlKey: !apple, metaKey: apple, bubbles: true, cancelable: true, ...extra,
      });
      const section = document.getElementById("section");
      await React.act(async () => section.dispatchEvent(event));
      await React.act(async () => section.dispatchEvent(new dom.window.KeyboardEvent("keyup", { key: event.key, bubbles: true })));
      return event;
    };
    await check({ createCalls, paletteCalls, press, updateFlags: async (values) => { Object.assign(flags, values); await render(); } });
  } finally {
    await React.act(async () => reactRoot.unmount());
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
    dom.window.close();
  }
}

const legacyArgs = [
  { sectionId: 1, sectionTitle: "Bugs", position: "top" },
  { defaultEditMode: "Description-ai", defaultFocus: "Description" },
];

for (const apple of [false, true]) {
  const chord = apple ? "Cmd+J" : "Ctrl+J";

  test(`${chord} never opens the legacy page while the capture hook owns it`, async () => {
    await withBoard({ apple }, async ({ press, createCalls, paletteCalls }) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        assert.equal((await press()).defaultPrevented, true, "Ctrl+J must never open browser downloads");
        assert.deepEqual(createCalls, []);
        assert.deepEqual(paletteCalls, []);
      }
    });
  });

  test(`${chord} leaves the capture hook to open Compose and never opens the legacy page`, async () => {
    await withBoard({ apple, commandCenter: true }, async ({ press, createCalls, paletteCalls }) => {
      await press();
      assert.deepEqual(createCalls, []);
      assert.deepEqual(paletteCalls, [{ show: true, mode: 0, paletteTab: "compose" }], "Ctrl+J opens Compose from the first press");
    });
  });

  test(`${chord} pending guard leaves plain C and non-command J behavior unchanged`, async () => {
    await withBoard({ apple }, async ({ press, createCalls }) => {
      assert.equal((await press({ ctrlKey: false, metaKey: false })).defaultPrevented, false);
      assert.deepEqual(createCalls, []);
      assert.equal((await press({ key: "c", code: "KeyC", keyCode: 67, ctrlKey: false, metaKey: false })).defaultPrevented, true);
      assert.deepEqual(createCalls, [[legacyArgs[0], undefined]]);
    });
  });
}
