const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const ts = require("typescript");
const { definitions } = require("./helpers/flag-files.cjs");

const root = path.resolve(__dirname, "..");
const FLAG = "htpr-9931-stop-startup-refetches";

function compile(relative, stubs) {
  const source = fs.readFileSync(path.join(root, relative), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", compiled)(
    (specifier) => (specifier in stubs ? stubs[specifier] : require(specifier)),
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}

function flagStubs(stopStartupRefetches) {
  return {
    "@/hooks/useFlag": { useFlag: (key) => key === FLAG && stopStartupRefetches },
    "@/lib/flags/keys": { HTPR_9931_STOP_STARTUP_REFETCHES_FLAG: FLAG },
  };
}

function withDom(t) {
  const { JSDOM } = require("jsdom");
  const dom = new JSDOM("<div id='root'></div>", {
    url: "https://app.hypertask.ai/my-tasks",
    pretendToBeVisual: true,
  });
  const names = ["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]);  Object.defineProperty(global, "window", { configurable: true, writable: true, value: dom.window });
  Object.defineProperty(global, "document", { configurable: true, writable: true, value: dom.window.document });
  Object.defineProperty(global, "navigator", { configurable: true, writable: true, value: { onLine: true } });
  global.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => {
    dom.window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(global, name, descriptor);
      else delete global[name];
    }
  });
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

async function mountBoardRealtime(t, { stopStartupRefetches }) {
  withDom(t);
  const channel = bindings({ subscribed: false });
  const connection = bindings({ state: "connected" });
  const client = { connection, subscribe: () => channel, unsubscribe() {} };
  const fullReconciles = [];
  const scopedReconciles = [];
  const planningRefetches = [];
  const queryClient = { refetchQueries: async (filters) => { planningRefetches.push(filters); } };
  const { useBoardRealtime } = compile("src/hooks/realtime/useBoardRealtime.ts", {
    ...flagStubs(stopStartupRefetches),
    react: React,
    "@tanstack/react-query": { useQueryClient: () => queryClient },
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
    "@/lib/firstScreen/boardDocument": { getBoardDocument: () => ({}) },
    "@/lib/realtime/client": {
      connectRealtimeClient: async () => client,
      releaseRealtimeClientIfIdle() {},
      localRealtimeOptedIn: () => false,
    },
    "@/lib/realtime/shared": { BOARD_EVENT: "board:changed", boardChannel: (id) => `private-board-${id}` },
    "@/lib/projectPlanning": { projectPlanningQueryKey: (id) => ["planning", id] },
    "@/lib/boardSync/reconcileActiveBoardQuery": {
      reconcileActiveBoardQuery: async (...args) => { fullReconciles.push(args); },
      reconcileActiveBoardTasks: async (...args) => { scopedReconciles.push(args); },
    },
    "@/lib/realtime/latencyCanary": { runRealtimeReconciliation: ({ reconcile }) => reconcile() },
    "@/lib/realtime/boardRealtimeEventHandler": { createBoardRealtimeEventHandler: (refetch) => () => refetch("event") },
  });
  const { createRoot } = require("react-dom/client");
  const Board = ({ projectId }) => { useBoardRealtime(projectId, { accountId: 8 }); return null; };
  const instance = createRoot(document.getElementById("root"));
  const render = async (projectId) => {
    await React.act(async () => instance.render(React.createElement(Board, { projectId })));
  };
  await render(15);
  t.after(async () => { await React.act(async () => instance.unmount()); });
  return {
    channel,
    connection,
    fullReconciles,
    scopedReconciles,
    planningRefetches,
    render,
    emit: async (target, event, payload) => { await React.act(async () => target.emit(event, payload)); },
  };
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

function mountMyTasksRealtime(stopStartupRefetches) {
  const cleanups = [];
  const connection = bindings({ state: "connected" });
  const client = { connection, subscribe: () => bindings({}), unsubscribe() {} };
  const { useMyTasksRealtime } = compile("src/hooks/realtime/useMyTasksRealtime.ts", {
    ...flagStubs(stopStartupRefetches),
    react: {
      useEffect(effect) {
        const cleanup = effect();
        if (typeof cleanup === "function") cleanups.push(cleanup);
      },
      useRef: (initial) => ({ current: initial }),
    },
    "@/lib/realtime/client": { connectRealtimeClient: async () => client, releaseRealtimeClientIfIdle() {} },
    "@/lib/realtime/shared": { BOARD_EVENT: "board:changed", boardChannel: (id) => `private-project-${id}` },
  });
  return { cleanups, connection, useMyTasksRealtime };
}

const settle = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

test("the first My Tasks connection skips its startup refresh and a reconnect still reconciles", async (t) => {
  withDom(t);
  const tasks = mountMyTasksRealtime(true);
  const triggers = [];
  t.after(() => tasks.cleanups.reverse().forEach((cleanup) => cleanup()));
  tasks.useMyTasksRealtime(6, [15], true, (trigger) => { triggers.push(trigger); });
  await settle();
  assert.deepEqual(triggers, []);

  await React.act(async () => tasks.connection.emit("connected"));
  assert.deepEqual(triggers, ["realtime"]);
});

test("a My Tasks load without the flag keeps its startup refresh", async (t) => {
  withDom(t);
  const tasks = mountMyTasksRealtime(false);
  const triggers = [];
  t.after(() => tasks.cleanups.reverse().forEach((cleanup) => cleanup()));
  tasks.useMyTasksRealtime(6, [15], true, (trigger) => { triggers.push(trigger); });
  await settle();
  assert.deepEqual(triggers, ["initial"]);
});

async function mountFlagProvider(t, { flagOn }) {
  withDom(t);
  const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
  const requests = [];
  const previousFetch = global.fetch;
  global.fetch = async (url) => {
    requests.push(url);
    return { ok: true, json: async () => ({ flags: { [FLAG]: flagOn } }) };
  };
  t.after(() => { global.fetch = previousFetch; });
  const { FeatureFlagProvider } = compile("src/hooks/useFlag.tsx", {
    "@/hooks/General/useHydrated": { useHydrated: () => true },
    "@/lib/flags/keys": { HTPR_9931_STOP_STARTUP_REFETCHES_FLAG: FLAG },
    "@/lib/realtime/client": { connectRealtimeClient: async () => null, releaseRealtimeClientIfIdle() {} },
    "@/lib/realtime/shared": { FEATURE_FLAGS_EVENT: "flags", featureFlagsChannel: () => "flags" },
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const initialFlags = { accountId: 985, evaluatedAt: "2026-12-03T00:00:00.000Z", values: { [FLAG]: flagOn } };
  const { createRoot } = require("react-dom/client");
  const instance = createRoot(document.getElementById("root"));
  const tree = React.createElement(
    QueryClientProvider,
    { client: queryClient },
    React.createElement(FeatureFlagProvider, { userId: 985, initialFlags }, React.createElement("div", null)),
  );
  await React.act(async () => instance.render(tree));
  await settle();
  t.after(async () => { await React.act(async () => instance.unmount()); });
  return requests;
}

test("a seeded flags read stays put on mount when the flag is on", async (t) => {
  const requests = await mountFlagProvider(t, { flagOn: true });
  assert.deepEqual(requests, []);
});

test("a seeded flags read without the flag still refreshes on mount", async (t) => {
  const requests = await mountFlagProvider(t, { flagOn: false });
  assert.deepEqual(requests, ["/api/flags"]);
});
