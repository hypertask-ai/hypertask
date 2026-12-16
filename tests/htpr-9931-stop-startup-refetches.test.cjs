const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { JSDOM } = require("jsdom");
const { loadModule } = require("./helpers/loadModule.cjs");
const { definitions } = require("./helpers/flag-files.cjs");

const FLAG = "htpr-9931-stop-startup-refetches";

function flagStubs(stopStartupRefetches) {
  return {
    "@/hooks/useFlag": { useFlag: (key) => key === FLAG && stopStartupRefetches },
    "@/lib/flags/keys": { HTPR_9931_STOP_STARTUP_REFETCHES_FLAG: FLAG },
  };
}

function showDom(t) {
  const dom = new JSDOM("<div id='root'></div>", {
    url: "https://app.hypertask.ai/my-tasks",
    pretendToBeVisual: true,
  });
  const names = ["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);
  Object.defineProperty(global, "window", { configurable: true, writable: true, value: dom.window });
  Object.defineProperty(global, "document", { configurable: true, writable: true, value: dom.window.document });
  Object.defineProperty(global, "navigator", { configurable: true, writable: true, value: { onLine: true, userAgent: "" } });
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const cleanup = () => {
    dom.window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  };
  return { dom, cleanup };
}

function bindings(properties) {
  const bound = new Map();
  return {
    ...properties,
    bind(event, callback) {
      if (!bound.has(event)) bound.set(event, new Set());
      bound.get(event).add(callback);
    },
    unbind(event, callback) {
      bound.get(event)?.delete(callback);
    },
    emit(event, payload) {
      for (const callback of [...(bound.get(event) ?? [])]) callback(payload);
    },
  };
}

const settle = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

async function mountBoardRealtime(t, { stopStartupRefetches }) {
  const { cleanup } = showDom(t);
  let instance = null;
  t.after(async () => {
    try {
      if (instance) await React.act(async () => instance.unmount());
    } finally {
      cleanup();
    }
  });
  const channel = bindings({ subscribed: false });
  const connection = bindings({ state: "connected" });
  const client = { connection, subscribe: () => channel, unsubscribe() {} };
  const fullReconciles = [];
  const scopedReconciles = [];
  const planningRefetches = [];
  const queryClient = {
    refetchQueries: async (filters) => {
      planningRefetches.push(filters);
    },
  };
  const { useBoardRealtime } = loadModule("src/hooks/realtime/useBoardRealtime.ts", {
    ...flagStubs(stopStartupRefetches),
    react: React,
    "@tanstack/react-query": { useQueryClient: () => queryClient },
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
    "@/lib/firstScreen/boardDocument": { getBoardDocument: () => ({}) },
    "@/lib/realtime/client": {
      connectRealtimeClient: async () => client,
      releaseRealtimeClientIfIdle() {},
      retainRealtimeChannel: require("./helpers/realtimeClientStub.cjs"),
      localRealtimeOptedIn: () => false,
    },
    "@/lib/realtime/shared": { BOARD_EVENT: "board:changed", boardChannel: (id) => `private-board-${id}` },
    "@/lib/projectPlanning": { projectPlanningQueryKey: (id) => ["planning", id] },
    "@/lib/boardSync/reconcileActiveBoardQuery": {
      reconcileActiveBoardQuery: async (...args) => {
        fullReconciles.push(args);
      },
      reconcileActiveBoardTasks: async (...args) => {
        scopedReconciles.push(args);
      },
    },
    "@/lib/realtime/latencyCanary": { runRealtimeReconciliation: ({ reconcile }) => reconcile() },
    "@/lib/realtime/boardRealtimeEventHandler": { createBoardRealtimeEventHandler: (refetch) => () => refetch("event") },
  });
  const { createRoot } = require("react-dom/client");
  const Board = ({ projectId }) => {
    useBoardRealtime(projectId, { accountId: 8 });
    return null;
  };
  instance = createRoot(document.getElementById("root"));
  const render = async (projectId) => {
    await React.act(async () => instance.render(React.createElement(Board, { projectId })));
  };
  await render(15);
  return {
    channel,
    connection,
    fullReconciles,
    scopedReconciles,
    planningRefetches,
    render,
    emit: async (target, event, payload) => {
      await React.act(async () => target.emit(event, payload));
    },
  };
}

function installGlobalDom() {
  const listeners = new Map();
  const target = (name, properties = {}) => ({
    ...properties,
    addEventListener: (event, callback) => listeners.set(`${name}:${event}`, callback),
    removeEventListener: (event) => listeners.delete(`${name}:${event}`),
  });
  const original = {
    document: global.document,
    window: global.window,
    navigator: Object.getOwnPropertyDescriptor(global, "navigator"),
    setInterval: global.setInterval,
    clearInterval: global.clearInterval,
  };
  const intervals = new Map();
  let nextIntervalId = 1;
  global.document = target("document", { visibilityState: "visible" });
  global.window = target("window");
  Object.defineProperty(global, "navigator", { configurable: true, value: { onLine: true, userAgent: "" } });
  global.setInterval = (callback) => {
    const id = nextIntervalId++;
    intervals.set(id, callback);
    return id;
  };
  global.clearInterval = (id) => intervals.delete(id);
  return () => {
    global.document = original.document;
    global.window = original.window;
    global.setInterval = original.setInterval;
    global.clearInterval = original.clearInterval;
    if (original.navigator) Object.defineProperty(global, "navigator", original.navigator);
    else delete global.navigator;
  };
}

function mountMyTasksRealtime(t, stopStartupRefetches) {
  const cleanupDom = installGlobalDom();
  const cleanups = [];
  const connection = bindings({ state: "connected" });
  const client = { connection, subscribe: () => bindings({}), unsubscribe() {} };
  const { useMyTasksRealtime } = loadModule("src/hooks/realtime/useMyTasksRealtime.ts", {
    ...flagStubs(stopStartupRefetches),
    react: {
      useEffect(effect) {
        const cleanup = effect();
        if (typeof cleanup === "function") cleanups.push(cleanup);
      },
      useRef: (initial) => ({ current: initial }),
    },
    "@/lib/realtime/client": { connectRealtimeClient: async () => client, releaseRealtimeClientIfIdle() {}, retainRealtimeChannel: require("./helpers/realtimeClientStub.cjs") },
    "@/lib/realtime/shared": { BOARD_EVENT: "board:changed", boardChannel: (id) => `private-project-${id}` },
  });
  return { cleanups, connection, useMyTasksRealtime, cleanupDom };
}

test("the flag ships as an owner and QA improvement with a small release risk", () => {
  const definition = definitions().find((entry) => entry.key === FLAG);
  assert.equal(definition.kind, "improvement");
  assert.equal(definition.defaultMode, "OWNER_AND_QA");
  assert.equal(definition.shippedOn, "2026-12-03");
  assert.equal(definition.releaseRisk.risk, "small");
});

test("the first board subscription skips catch-up while a later board still reconciles", async (t) => {
  const board = await mountBoardRealtime(t, { stopStartupRefetches: true });
  board.channel.subscribed = true;
  await board.emit(board.channel, "pusher:subscription_succeeded");
  assert.deepEqual(board.scopedReconciles, []);
  assert.deepEqual(board.fullReconciles, []);
  assert.deepEqual(board.planningRefetches, [], "the board just loaded, so planning stays put");

  await board.render(16);
  await settle();
  assert.equal(board.scopedReconciles.length, 1, "opening another board still catches up");

  await board.emit(board.connection, "connected");
  assert.equal(board.fullReconciles.length, 1, "a reconnect still reconciles the board");
});

test("a cold board load without the flag keeps the startup catch-up", async (t) => {
  const board = await mountBoardRealtime(t, { stopStartupRefetches: false });
  board.channel.subscribed = true;
  await board.emit(board.channel, "pusher:subscription_succeeded");
  assert.equal(board.scopedReconciles.length, 1);
  assert.equal(board.planningRefetches.length, 1);
});

test("the first My Tasks connection skips its startup refresh and a reconnect still reconciles", async (t) => {
  const tasks = mountMyTasksRealtime(t, true);
  const triggers = [];
  t.after(() => {
    try {
      tasks.cleanups.reverse().forEach((cleanup) => cleanup());
    } finally {
      tasks.cleanupDom();
    }
  });
  tasks.useMyTasksRealtime(6, [15], true, (trigger) => {
    triggers.push(trigger);
  });
  await settle();
  assert.deepEqual(triggers, []);

  await React.act(async () => tasks.connection.emit("connected"));
  assert.deepEqual(triggers, ["realtime"]);
});

test("a My Tasks load without the flag keeps its startup refresh", async (t) => {
  const tasks = mountMyTasksRealtime(t, false);
  const triggers = [];
  t.after(() => {
    try {
      tasks.cleanups.reverse().forEach((cleanup) => cleanup());
    } finally {
      tasks.cleanupDom();
    }
  });
  tasks.useMyTasksRealtime(6, [15], true, (trigger) => {
    triggers.push(trigger);
  });
  await settle();
  assert.deepEqual(triggers, ["initial"]);
});
