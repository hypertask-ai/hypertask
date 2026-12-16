const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");

const { AudioButton } = loadModule("src/components/RTE/Components/AudioButton.tsx", {
  "@/lib/state": { useRecoilValue: (atom) => atom.key === "currentProject" ? null : { taskProjectId: 42 } },
  "@/store": { currentProjectAtom: { key: "currentProject" }, inViewObjectAtom: { key: "inView" } },
  "@/lib/contexts/mobileContext": { MobileViewContext: React.createContext(false) },
  "@/lib/contexts/deviceContext": { useDeviceContext: () => false },
  "@/lib/configs/aiTaskWriter.config": { aiTaskWriterConfig: { fontSizes: { moderateIcon: 16 } } },
  "@/components/Common/Tooltip": { default: () => null },
  "@/utils/undoActions/helperFuncs": { cn: (...parts) => parts.filter(Boolean).join(" ") },
  "@/lib/errors/userError": { notifyError: () => {} },
  "lucide-react": { Check: () => null, ChevronDown: () => null, Loader2: () => null, Mic: () => null, X: () => null },
});
const { createDictationCoordinator } = loadModule("src/lib/dictationCoordinator.ts");

class FakeAudioContext {
  constructor() { this.state = "running"; }
  resume() { return Promise.resolve(); }
  close() { this.state = "closed"; return Promise.resolve(); }
  createMediaStreamSource() { return { connect() {} }; }
  createAnalyser() {
    return { fftSize: 0, smoothingTimeConstant: 0, connect() {}, getByteTimeDomainData(buffer) { buffer.fill(128); } };
  }
  createMediaStreamDestination() { return { stream: { id: "graph", getTracks: () => [] } }; }
}

const createMic = () => {
  let stopped = 0;
  const track = { stop() { stopped += 1; } };
  return { mic: { id: "mic", getTracks: () => [track] }, get stopped() { return stopped; } };
};

const makeRecorderClass = (onStop) => {
  const instances = [];
  class FakeMediaRecorder {
    static isTypeSupported() { return true; }
    constructor(stream, options) {
      this.stream = stream;
      this.mimeType = options?.mimeType ?? "audio/webm";
      this.state = "inactive";
      this.listeners = new Map();
      instances.push(this);
    }
    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(listener);
    }
    removeEventListener(type, listener) { this.listeners.get(type)?.delete(listener); }
    start() { this.state = "recording"; }
    requestData() {}
    stop() { this.state = "inactive"; if (onStop) onStop(this); }
  }
  return { instances, FakeMediaRecorder };
};

const withDom = async (callback) => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "https://app.hypertask.ai/" });
  const keys = ["window", "document", "HTMLElement", "navigator", "localStorage", "IS_REACT_ACT_ENVIRONMENT", "requestAnimationFrame", "cancelAnimationFrame", "AudioContext", "MediaRecorder"];
  const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]));
  let root;
  let active = true;
  const unmount = async () => {
    if (!active || !root) return;
    active = false;
    await React.act(async () => root.unmount());
  };
  try {
    global.window = dom.window;
    global.document = dom.window.document;
    global.HTMLElement = dom.window.HTMLElement;
    global.navigator = dom.window.navigator;
    global.localStorage = dom.window.localStorage;
    global.IS_REACT_ACT_ENVIRONMENT = true;
    global.requestAnimationFrame = () => 1;
    global.cancelAnimationFrame = () => {};
    global.AudioContext = FakeAudioContext;
    dom.window.AudioContext = FakeAudioContext;
    dom.window.requestAnimationFrame = global.requestAnimationFrame;
    dom.window.cancelAnimationFrame = global.cancelAnimationFrame;
    root = createRoot(dom.window.document.getElementById("root"));
    await callback({ dom, root, container: dom.window.document.getElementById("root"), unmount });
  } finally {
    await unmount();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
    dom.window.close();
  }
};

const installMedia = (getUserMedia) => {
  Object.defineProperty(global.navigator, "mediaDevices", {
    configurable: true,
    writable: true,
    value: { getUserMedia, enumerateDevices: async () => [] },
  });
};

const installRecorder = (MediaRecorderClass, dom) => {
  global.MediaRecorder = MediaRecorderClass;
  dom.window.MediaRecorder = MediaRecorderClass;
};

const renderButton = async (root, props = {}) => {
  await React.act(async () => {
    root.render(React.createElement(AudioButton, {
      id: "test-audio-button",
      editor: null,
      callbackHandler: () => {},
      toggleRecording: () => {},
      ariaLabel: "Start dictation",
      ...props,
    }));
  });
  return document.getElementById("test-audio-button");
};

const click = async (element, dom) => {
  await React.act(async () => {
    element.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  });
};

test("a stop error clears transcribing state and releases the microphone and lease", async () => {
  await withDom(async ({ dom, root, container }) => {
    const micState = createMic();
    installMedia(async () => micState.mic);
    const { instances, FakeMediaRecorder } = makeRecorderClass(() => { throw new Error("recorder inactive"); });
    installRecorder(FakeMediaRecorder, dom);
    const processing = [];
    const coordinator = createDictationCoordinator(() => {});
    const button = await renderButton(root, {
      dictationCoordinator: coordinator,
      onProcessingChange: (value) => processing.push(value),
    });
    await click(button, dom);
    assert.equal(instances.length, 1);
    const send = container.querySelector('[aria-label="Send"]');
    assert.ok(send);
    await click(send, dom);
    assert.equal(processing.at(-1), false);
    assert.equal(micState.stopped, 1);
    const lease = coordinator.acquire();
    assert.ok(lease);
    coordinator.release(lease);
  });
});

test("double-clicking the record button starts one microphone and one recorder", async () => {
  await withDom(async ({ dom, root }) => {
    const micState = createMic();
    let getUserMediaCalls = 0;
    let resolveMic;
    installMedia(() => {
      getUserMediaCalls += 1;
      return new Promise((resolve) => { resolveMic = resolve; });
    });
    const { instances, FakeMediaRecorder } = makeRecorderClass();
    installRecorder(FakeMediaRecorder, dom);
    const button = await renderButton(root);
    await React.act(async () => {
      button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
      button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(getUserMediaCalls, 1);
    await React.act(async () => {
      resolveMic(micState.mic);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(instances.length, 1);
    assert.equal(micState.stopped, 0);
  });
});

test("unmounting during microphone startup stops the late stream and never records", async () => {
  await withDom(async ({ dom, root, unmount }) => {
    const micState = createMic();
    let resolveMic;
    installMedia(() => new Promise((resolve) => { resolveMic = resolve; }));
    const { instances, FakeMediaRecorder } = makeRecorderClass();
    installRecorder(FakeMediaRecorder, dom);
    const button = await renderButton(root);
    await click(button, dom);
    await unmount();
    await React.act(async () => {
      resolveMic(micState.mic);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(micState.stopped, 1);
    assert.equal(instances.length, 0);
  });
});
