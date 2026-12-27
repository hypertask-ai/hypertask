const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = () => {};
const shared = loadModule("src/lib/realtime/shared.ts");

function bindingTarget(properties) {
  const bindings = [];
  return Object.assign(properties, {
    bind: (event, listener) => bindings.push({ event, listener }),
    unbind: (event, listener) => {
      const index = bindings.findIndex((binding) => binding.event === event && binding.listener === listener);
      if (index !== -1) bindings.splice(index, 1);
    },
    emit: (event, payload) => {
      for (const binding of [...bindings]) if (binding.event === event) binding.listener(payload);
    },
  });
}

function fakePusher() {
  const channels = new Map();
  const client = {
    subscribes: [],
    unsubscribes: [],
    connection: bindingTarget({ state: "connected" }),
    allChannels: () => [...channels.values()],
    connect: noop,
    disconnect: noop,
    subscribe(name) {
      client.subscribes.push(name);
      const channel = channels.get(name) ?? bindingTarget({ name, subscribed: true, subscriptionPending: false });
      channel.subscriptionCancelled = false;
      channels.set(name, channel);
      return channel;
    },
    unsubscribe(name) {
      client.unsubscribes.push(name);
      const channel = channels.get(name);
      if (channel?.subscriptionPending) channel.subscriptionCancelled = true;
      else channels.delete(name);
    },
    emit: (name, event, payload) => channels.get(name)?.emit(event, payload),
  };
  return client;
}

function loadRealtimeClient(stubs = {}, globals = {}) {
  return loadModule("src/lib/realtime/client.ts", {
    "./batchAuthorizer": { createPusherChannelAuthorizer: noop },
    ...stubs,
  }, { globals });
}

function reactStub(effects) {
  return {
    useEffect: (effect) => effects.push(effect),
    useMemo: (build) => build(),
    useRef: (current) => ({ current }),
    useState: (initial) => [typeof initial === "function" ? initial() : initial, noop],
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

const views = [
  {
    label: "Agent Chat",
    channelName: shared.userChannel(6),
    event: shared.AGENT_CHAT_EVENT,
    mount({ react, realtime, onRefresh }) {
      loadModule("src/app/agents/chat/useAgentChatStream.ts", {
        react, "@/lib/realtime/client": realtime,
      }).useAgentChatStream({
        currentUser: { id: 6 }, session: null, awaiting: false, setAwaitingSince: noop, setReplyTimedOut: noop,
        sessionIdRef: { current: "a" }, selectedIdRef: { current: null }, rosterGenRef: { current: 0 },
        loadMessages: onRefresh, setAgents: noop, loadAgents: async () => [],
      });
    },
    payload: { sessionId: "a" },
  },
  {
    label: "Agent detail",
    channelName: shared.boardChannel(15),
    event: shared.BOARD_EVENT,
    mount({ react, realtime, effects, onRefresh }) {
      loadModule("src/app/agents/[agentId]/useAgentDetailSubscriptions.ts", {
        react, "@/lib/realtime/client": realtime,
      }, { globals: { setTimeout: (callback) => { callback(); return 1; }, clearTimeout: noop } }).useAgentDetailSubscriptions({
        agentId: "agent", agent: { id: "agent", boards: [{ id: 15 }] }, fetchAgentRefresh: async () => onRefresh(),
      });
      effects.shift();
    },
  },
  {
    label: "Task comments",
    channelName: shared.taskChannel(42),
    event: shared.COMMENT_EVENT,
    mount({ react, realtime, onRefresh }) {
      const eventTarget = { addEventListener: noop, removeEventListener: noop };
      loadModule("src/hooks/realtime/useTaskCommentsRealtime.ts", {
        react,
        "@tanstack/react-query": { useQueryClient: () => ({}) },
        "@/lib/realtime/client": realtime,
        "@/lib/realtime/taskCommentsRefresh": { refreshTaskComments: async () => onRefresh() },
        "@/lib/taskDetailReads": {},
      }, {
        globals: {
          document: { ...eventTarget, visibilityState: "visible" }, window: eventTarget, navigator: { onLine: true },
        },
      }).useTaskCommentsRealtime(42);
    },
  },
  {
    label: "Time tracking",
    channelName: shared.timeTaskChannel(42),
    event: shared.TIME_EVENT,
    mount({ react, realtime, onRefresh }) {
      loadModule("src/hooks/Task Detail/useTimeTracking.ts", {
        react,
        "@tanstack/react-query": {
          useMutation: () => ({}), useQuery: () => ({}),
          useQueryClient: () => ({ invalidateQueries: async () => onRefresh() }),
        },
        "@/hooks/General/useHydrated": { useHydrated: () => true },
        "@/lib/firstScreen/SurfaceContext": { useFirstScreenSurface: () => null },
        "@/lib/state": {},
        "@/store": {},
        "@/lib/realtime/client": realtime,
      }).useTaskTime(42);
    },
  },
];

for (const { label, channelName, event, mount, payload } of views) {
  test(`${label} leaves a shared channel live for the view that still holds it`, async () => {
    const client = fakePusher();
    const realtime = { ...loadRealtimeClient(), connectRealtimeClient: async () => client };
    const received = [];
    const holder = realtime.retainRealtimeChannel(client, channelName);
    holder.bind("holder-event", (value) => received.push(value));

    const effects = [];
    let refreshes = 0;
    mount({ react: reactStub(effects), realtime, effects, onRefresh: () => { refreshes += 1; } });
    const cleanups = effects.map((effect) => effect());
    await settle();
    client.emit(channelName, event, payload);
    await settle();
    assert.ok(refreshes > 0, "the mounted view receives its own event");

    for (const cleanup of cleanups) cleanup?.();
    const refreshesAtExit = refreshes;
    client.emit(channelName, "holder-event", "still live");
    client.emit(channelName, event, payload);
    await settle();
    assert.deepEqual(client.unsubscribes, []);
    assert.deepEqual(received, ["still live"]);
    assert.equal(refreshes, refreshesAtExit, "the closed view stops listening");

    holder.release();
    assert.deepEqual(client.unsubscribes, [channelName], "the last holder closes the channel once");
  });
}

test("reopening a view revives a channel released while its subscription was pending", () => {
  const client = fakePusher();
  const { retainRealtimeChannel } = loadRealtimeClient();
  const first = retainRealtimeChannel(client, "private-user-6");
  const [channel] = client.allChannels();
  Object.assign(channel, { subscribed: false, subscriptionPending: true });
  first.release();
  assert.equal(channel.subscriptionCancelled, true);

  retainRealtimeChannel(client, "private-user-6");
  assert.equal(channel.subscriptionCancelled, false);
  assert.deepEqual(client.subscribes, ["private-user-6", "private-user-6"]);
});

test("a failed Pusher constructor does not block the next connection attempt", async () => {
  const client = fakePusher();
  const warnings = [];
  let attempts = 0;
  function FlakyPusher() {
    attempts += 1;
    if (attempts === 1) throw new Error("constructor failed");
    return client;
  }
  const eventTarget = { addEventListener: noop, removeEventListener: noop };
  const { connectRealtimeClient } = loadRealtimeClient({ "pusher-js": { default: FlakyPusher } }, {
    process: { env: { NEXT_PUBLIC_PUSHER_KEY: "app-key" } },
    document: { ...eventTarget, visibilityState: "visible" },
    window: {
      ...eventTarget,
      location: { hostname: "app.hypertask.ai", search: "" },
      navigator: { webdriver: false, userAgent: "Mozilla/5.0" },
      sessionStorage: { getItem: () => null, removeItem: noop, setItem: noop },
    },
    console: { warn: (...args) => warnings.push(args) },
    setTimeout: () => 1,
    clearTimeout: noop,
  });

  assert.equal(await connectRealtimeClient(), null);
  assert.equal(warnings.length, 1);
  assert.equal(await connectRealtimeClient(), client);
  assert.equal(attempts, 2);
});

function loadFirebase(existingApps) {
  const calls = [];
  const { app } = loadModule("src/firebase.ts", {
    "firebase/app": {
      getApps: () => existingApps,
      getApp: () => { calls.push("getApp"); return existingApps[0]; },
      initializeApp: () => { calls.push("initializeApp"); return "created"; },
    },
  });
  return { app, calls };
}

test("Firebase starts once and reuses the running app", () => {
  assert.deepEqual(loadFirebase([]), { app: "created", calls: ["initializeApp"] });
  assert.deepEqual(loadFirebase(["running"]), { app: "running", calls: ["getApp"] });
});
