const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const React = require("react");
const { act } = React;
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");

const { stubModule } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");

const tooltipProps = [];

function loadAudioButton(t) {
  stubModule(t, "src/components/Common/Tooltip.tsx", {
    default: (props) => {
      tooltipProps.push(props);
      return null;
    },
  });
  stubModule(t, "src/lib/contexts/deviceContext.tsx", {
    useDeviceContext: () => false,
  });
  stubModule(t, "src/lib/state.tsx", {
    useRecoilValue: () => null,
  });
  stubModule(t, "src/store/index.ts", {
    currentProjectAtom: {},
  });
  stubModule(t, "src/utils/undoActions/helperFuncs.ts", {
    cn: (...args) => args.filter(Boolean).join(" "),
  });
  stubModule(t, "react-hot-toast", {
    default: { error: () => {} },
  });
  const jiti = require("jiti")(__filename, {
    interopDefault: true,
    jsx: true,
    alias: { "@": path.join(root, "src") },
  });
  return {
    MobileViewContext: jiti(path.join(root, "src/lib/contexts/mobileContext.tsx")).MobileViewContext,
    RealAudioButton: jiti(path.join(root, "src/components/RTE/Components/AudioButton.tsx")).AudioButton,
  };
}

const renderMic = (t, id) => {
  const { MobileViewContext, RealAudioButton } = loadAudioButton(t);
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='root'></div></body></html>",
    { url: "https://app.hypertask.ai/" },
  );
  const globalsSnapshot = new Map(
    ["window", "document", "HTMLElement", "Node", "Event", "MouseEvent",
      "IS_REACT_ACT_ENVIRONMENT", "localStorage"].map((key) => [
      key,
      Object.prototype.hasOwnProperty.call(global, key),
    ]),
  );
  const previousGlobals = Object.fromEntries(
    [...globalsSnapshot].map(([key, existed]) => [key, global[key]]),
  );
  Object.assign(global, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
    localStorage: dom.window.localStorage,
  });

  tooltipProps.length = 0;
  const rootEl = dom.window.document.getElementById("root");
  const reactRoot = createRoot(rootEl);
  act(() => {
    reactRoot.render(
      React.createElement(
        MobileViewContext.Provider,
        { value: false },
        React.createElement(RealAudioButton, {
          id,
          editor: null,
          callbackHandler: () => {},
          toggleRecording: () => {},
          ariaLabel: "Dictate message",
        }),
      ),
    );
  });
  const mic = dom.window.document.getElementById(id);
  assert.ok(mic, "mic element should render");
  act(() => {
    mic.dispatchEvent(
      new dom.window.MouseEvent("mouseover", { bubbles: true }),
    );
  });

  const bottoms = tooltipProps.map((props) => props.bottom);
  act(() => {
    reactRoot.unmount();
  });
  Object.assign(global, previousGlobals);
  for (const [key, existed] of globalsSnapshot) {
    if (!existed && Object.prototype.hasOwnProperty.call(global, key)) {
      delete global[key];
    }
  }
  return bottoms;
};

test("agent chat mic tooltips open upward", (t) => {
  assert.deepEqual(renderMic(t, "agent-chat-audio-button"), [45, 80]);
});

test("other mics keep their downward tooltips", (t) => {
  assert.deepEqual(renderMic(t, "create-comment-audio-button"), [-45, -80]);
});