const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { createRoot } = require("react-dom/client");
const { JSDOM } = require("jsdom");
const ts = require("typescript");

function bindingTarget(properties) {
  const bindings = new Map();
  return {
    ...properties,
    bind(event, callback) {
      if (!bindings.has(event)) bindings.set(event, new Set());
      bindings.get(event).add(callback);
    },
    unbind(event, callback) {
      bindings.get(event)?.delete(callback);
    },
    emit(event, payload) {
      for (const callback of [...(bindings.get(event) ?? [])]) callback(payload);
    },
  };
}

async function mountBoardRealtime(t, { realtime = false, subscribed = false, seeded = false, stopStartupRefetches = false, url = "https://app.hypertask.ai/project?id=15", intervalMs = 10_000 } = {}) {
  const dom = new JSDOM("<div id='root'></div>", {
    url,
    pretendToBeVisual: true,
  });
  const globals = ["window", "document", "navigator", "setInterval", "clearInterval", "IS_REACT_ACT_ENVIRONMENT"];
  const originals = globals.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]);
  Object.defineProperty(global, "window", { configurable: true, writable: true, value: dom.window });
  Object.defineProperty(global, "document", { configurable: true, writable: true, value: dom.window.document });
  Object.defineProperty(global, "navigator", { configurable: true, writable: true, value: { onLine: true } });
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const timers = new Map();
  let timerStarts = 0;
  global.setInterval = (callback, delay) => {
    assert.equal(delay, intervalMs);
    const id = ++timerStarts;
    timers.set(id, callback);
    return id;
  };
  global.clearInterval = (id) => timers.delete(id);

  let connects = 0;
  let subscribes = 0;
  const fullReconciles = [];
  const scopedReconciles = [];
  const triggers = [];
  const planningRefetches = [];
  const connection = bindingTarget({ state: "connected" });
  const channel = bindingTarget({ subscribed });
  const client = {
    connection,
    subscribe() { subscribes += 1; return channel; },
    unsubscribe() { channel.subscribed = false; },
  };
  const queryClient = {
    refetchQueries: async (filters) => { planningRefetches.push(filters); },
  };
  const mocks = {
    react: React,
    "@tanstack/react-query": { useQueryClient: () => queryClient },
    "@/hooks/useFlag": { useFlag: (key) => key === "htpr-9931-stop-startup-refetches" && stopStartupRefetches },
    "@/lib/flags/keys": { HTPR_9931_STOP_STARTUP_REFETCHES_FLAG: "htpr-9931-stop-startup-refetches" },
    "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
    "@/lib/firstScreen/boardDocument": { getBoardDocument: () => seeded ? {} : null },
    "@/lib/realtime/client": {
      connectRealtimeClient: async () => {
        connects += 1;
        if (connection.state === "unavailable") connection.state = "connecting";
        return realtime ? client : null;
      },
      releaseRealtimeClientIfIdle() {},
      localRealtimeOptedIn(hostname) {
        const loopback =
          hostname === "127.0.0.1" || hostname === "localhost";
        let loopbackBase = false;
        try {
          const base = new URL(process.env.NEXT_PUBLIC_BASEURL ?? "").hostname;
          loopbackBase = base === "127.0.0.1" || base === "localhost";
        } catch {}
        return loopback && (process.env.NEXT_PUBLIC_HT_LOCAL_REALTIME === "1" || loopbackBase);
      },
    },
    "@/lib/realtime/shared": {
      BOARD_EVENT: "board:changed",
      boardChannel: (id) => `private-board-${id}`,
    },
    "@/lib/projectPlanning": { projectPlanningQueryKey: (id) => ["planning", id] },
    "@/lib/boardSync/reconcileActiveBoardQuery": {
      reconcileActiveBoardQuery: async (...args) => { fullReconciles.push(args); },
      reconcileActiveBoardTasks: async (...args) => { scopedReconciles.push(args); },
    },
    "@/lib/realtime/latencyCanary": {
      runRealtimeReconciliation: ({ trigger, reconcile }) => { triggers.push(trigger); return reconcile(); },
    },
    "@/lib/realtime/boardRealtimeEventHandler": {
      createBoardRealtimeEventHandler: (refetch) => () => refetch("event"),
    },
  };
  const source = fs.readFileSync(path.join(__dirname, "../src/hooks/realtime/useBoardRealtime.ts"), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  new Function("require", "module", "exports", compiled)(
    (specifier) => mocks[specifier] ?? require(specifier), loaded, loaded.exports,
  );
  function Board({ projectId = 15, accountId = 8, options = { accountId } }) {
    loaded.exports.useBoardRealtime(projectId, options);
    return null;
  }
  const root = createRoot(document.getElementById("root"));
  t.after(async () => {
    await React.act(async () => root.unmount());
    assert.equal(timers.size, 0, "unmount must stop fallback polling");
    dom.window.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
  });
  const render = async (props = {}) => {
    await React.act(async () => root.render(React.createElement(Board, props)));
  };
  await render();
  return {
    queryClient, channel, connection, timers, fullReconciles, scopedReconciles, triggers, planningRefetches,
    connects: () => connects,
    subscribes: () => subscribes,
    timerStarts: () => timerStarts,
    render,
    tick: async () => {
      await React.act(async () => { for (const callback of [...timers.values()]) callback(); });
    },
    emit: async (target, event, payload) => {
      await React.act(async () => target.emit(event, payload));
    },
  };
}

test("fallback startup reuses the initial board load and polls only on the interval", async (t) => {
  const board = await mountBoardRealtime(t);
  assert.equal(board.scopedReconciles.length, 0, "the initial query already loaded the board");
  assert.equal(board.fullReconciles.length, 0);
  assert.equal(board.timers.size, 1);

  await board.render();
  assert.equal(board.connects(), 1, "rerendering must not restart realtime");
  assert.equal(board.timerStarts(), 1, "rerendering must not reset the polling clock");
  assert.equal(board.scopedReconciles.length, 0);
  await board.tick();
  assert.equal(board.scopedReconciles.length, 1, "one interval means one boardTasks reconcile");
  assert.equal(board.fullReconciles.length, 0, "fallback must not refetch getAll");
  assert.equal(board.planningRefetches.length, 1);
});

test("an opted-in local copy polls the fallback every two seconds", async (t) => {
  const previous = process.env.NEXT_PUBLIC_HT_LOCAL_REALTIME;
  process.env.NEXT_PUBLIC_HT_LOCAL_REALTIME = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_HT_LOCAL_REALTIME;
    else process.env.NEXT_PUBLIC_HT_LOCAL_REALTIME = previous;
  });
  const board = await mountBoardRealtime(t, {
    url: "http://127.0.0.1:3100/project?id=38",
    intervalMs: 2_000,
  });
  assert.equal(board.timers.size, 1);
  await board.tick();
  assert.equal(board.scopedReconciles.length, 1);
});

test("a loopback public base URL gives the local copy the two-second poll", async (t) => {
  const previous = process.env.NEXT_PUBLIC_BASEURL;
  process.env.NEXT_PUBLIC_BASEURL = "http://127.0.0.1:3100";
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASEURL;
    else process.env.NEXT_PUBLIC_BASEURL = previous;
  });
  const board = await mountBoardRealtime(t, {
    url: "http://127.0.0.1:3100/project?id=38",
    intervalMs: 2_000,
  });
  assert.equal(board.timers.size, 1);
  await board.tick();
  assert.equal(board.scopedReconciles.length, 1);
});

test("a default build keeps the ten-second fallback even on loopback", async (t) => {
  const board = await mountBoardRealtime(t, {
    url: "http://127.0.0.1:3100/project?id=38",
  });
  assert.equal(board.timers.size, 1);
  await board.tick();
  assert.equal(board.scopedReconciles.length, 1);
});

test("the local build opt-in does not accelerate a non-loopback fallback", async (t) => {
  const previous = process.env.NEXT_PUBLIC_HT_LOCAL_REALTIME;
  process.env.NEXT_PUBLIC_HT_LOCAL_REALTIME = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_HT_LOCAL_REALTIME;
    else process.env.NEXT_PUBLIC_HT_LOCAL_REALTIME = previous;
  });
  const board = await mountBoardRealtime(t);
  assert.equal(board.timers.size, 1);
  await board.tick();
  assert.equal(board.scopedReconciles.length, 1);
});

test("rerendering preserves the subscription and every real event uses scoped reconciliation", async (t) => {
  const board = await mountBoardRealtime(t, { realtime: true, subscribed: true });
  assert.equal(board.fullReconciles.length, 1, "one catch-up covers the query/subscription gap");
  await board.render();
  assert.equal(board.subscribes(), 1);
  assert.equal(board.fullReconciles.length, 1, "rerendering must not run catch-up again");

  await board.emit(board.channel, "board:changed", { action: "create" });
  assert.equal(board.scopedReconciles.length, 1);
  assert.equal(board.fullReconciles.length, 1);
  await board.render();
  await board.emit(board.channel, "board:changed", { action: "archive" });
  assert.equal(board.scopedReconciles.length, 2);
  assert.deepEqual(board.scopedReconciles, [
    [board.queryClient, 15, 8],
    [board.queryClient, 15, 8],
  ]);
  assert.equal(board.fullReconciles.length, 1);
  assert.deepEqual(board.triggers, ["event", "event"]);
  assert.equal(board.subscribes(), 1);
});

test("a document catches the subscription gap with a scoped background read, then re-proves access on reconnect", async (t) => {
  const board = await mountBoardRealtime(t, { realtime: true, seeded: true });
  assert.equal(board.fullReconciles.length, 0);
  assert.equal(board.scopedReconciles.length, 0);
  board.channel.subscribed = true;
  await board.emit(board.channel, "pusher:subscription_succeeded");
  assert.deepEqual(board.scopedReconciles, [[board.queryClient, 15, 8, { background: true }]]);
  assert.equal(board.fullReconciles.length, 0);
  await board.emit(board.channel, "pusher:subscription_succeeded");
  assert.equal(board.scopedReconciles.length, 1);
  board.connection.state = "connecting";
  await board.emit(board.connection, "state_change", { previous: "connected", current: "connecting" });
  board.connection.state = "connected";
  await board.emit(board.connection, "connected");
  await board.emit(board.channel, "pusher:subscription_succeeded");
  assert.equal(board.fullReconciles.length, 1);
});

test("a real dropped connection reconciles once after subscription recovery", async (t) => {
  const board = await mountBoardRealtime(t, { realtime: true, subscribed: true });
  await board.render();
  const initialReconciles = board.fullReconciles.length;
  board.connection.state = "unavailable";
  await board.emit(board.connection, "state_change", { previous: "connected", current: "unavailable" });
  assert.equal(board.timers.size, 1);
  assert.equal(board.scopedReconciles.length, 0, "disconnect must not add an immediate poll");
  await board.tick();
  assert.equal(board.scopedReconciles.length, 1);
  assert.equal(board.subscribes(), 2);
  board.connection.state = "connected";
  await board.emit(board.connection, "connected");
  board.channel.subscribed = true;
  await board.emit(board.channel, "pusher:subscription_succeeded");
  assert.equal(board.fullReconciles.length, initialReconciles + 1);
  assert.equal(board.timers.size, 0);
  await board.emit(board.channel, "pusher:subscription_succeeded");
  assert.equal(board.fullReconciles.length, initialReconciles + 1);
});

test("a brief real reconnect still re-proves account access without a flag", async (t) => {
  const board = await mountBoardRealtime(t, { realtime: true, subscribed: true });
  await board.render();
  const initialReconciles = board.fullReconciles.length;
  board.connection.state = "connecting";
  await board.emit(board.connection, "state_change", { previous: "connected", current: "connecting" });
  board.connection.state = "connected";
  await board.emit(board.connection, "connected");
  await board.emit(board.channel, "pusher:subscription_succeeded");
  assert.equal(board.fullReconciles.length, initialReconciles + 1);
  assert.equal(board.scopedReconciles.length, 0);
  assert.deepEqual(board.triggers, ["reconnect"]);
});

test("changing board or account still replaces the subscription", async (t) => {
  const board = await mountBoardRealtime(t, { realtime: true, subscribed: true });
  await board.render({ projectId: 16, accountId: 8 });
  assert.equal(board.subscribes(), 2);
  await board.render({ projectId: 16, accountId: 9 });
  assert.equal(board.subscribes(), 3);
});

test("events without an account still use full reconciliation", async (t) => {
  const board = await mountBoardRealtime(t, { realtime: true, subscribed: true });
  await board.render({ options: {} });
  const initialReconciles = board.fullReconciles.length;
  await board.emit(board.channel, "board:changed", { action: "rename" });
  assert.equal(board.fullReconciles.length, initialReconciles + 1);
  assert.equal(board.scopedReconciles.length, 0);
});
