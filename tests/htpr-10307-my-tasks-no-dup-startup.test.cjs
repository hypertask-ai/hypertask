const assert = require("node:assert/strict");
const test = require("node:test");
const { NextRequest, NextResponse } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

test("GET /api/my-tasks derives accessibleProjectIds from myTasks boards", async () => {
  const projectLookups = [];
  const boards = [
    { id: 7049, title: "Board A", labels: [], sections: [], members: [] },
    { id: 7283, title: "Board B", labels: [], sections: [], members: [] },
  ];
  const api = loadModule("src/app/api/my-tasks/route.ts", {
    "next/server": { NextResponse },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 985 }) },
    "@/utils/controllers/tasks/myTasks": {
      default: async () => ({ sections: [], tabs: ["All"], boards }),
    },
    "@/utils/controllers/projects/getAllMinimal": {
      default: async (...args) => {
        projectLookups.push(args);
        return { json: [] };
      },
    },
  });
  const response = await api.GET(
    new NextRequest("https://app.hypertask.ai/api/my-tasks?scopes=assigned"),
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.accessibleProjectIds, [7049, 7283]);
  assert.deepEqual(body.boards, boards);
  assert.deepEqual(projectLookups, []);
});

const settle = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};

function createEventTarget(properties = {}) {
  const listeners = new Map();
  return {
    ...properties,
    addEventListener(event, callback) {
      const callbacks = listeners.get(event) ?? new Set();
      callbacks.add(callback);
      listeners.set(event, callbacks);
    },
    removeEventListener(event, callback) {
      listeners.get(event)?.delete(callback);
    },
  };
}

test("useMyTasksRealtime waits for the fallback tick when connectRealtimeClient returns null", async () => {
  const cleanups = [];
  const intervals = new Map();
  const reconciliations = [];
  let nextIntervalId = 1;
  const original = {
    clearInterval: global.clearInterval,
    document: global.document,
    navigatorDescriptor: Object.getOwnPropertyDescriptor(global, "navigator"),
    setInterval: global.setInterval,
    window: global.window,
  };

  global.document = createEventTarget({ visibilityState: "visible" });
  global.window = createEventTarget();
  Object.defineProperty(global, "navigator", {
    configurable: true,
    value: { onLine: true },
  });
  global.setInterval = (callback) => {
    const id = nextIntervalId++;
    intervals.set(id, callback);
    return id;
  };
  global.clearInterval = (id) => intervals.delete(id);

  try {
    const hooks = loadModule("src/hooks/realtime/useMyTasksRealtime.ts", {
      react: {
        useEffect(effect) {
          const cleanup = effect();
          if (typeof cleanup === "function") cleanups.push(cleanup);
        },
        useRef(initialValue) {
          return { current: initialValue };
        },
      },
      "@/lib/realtime/client": {
        connectRealtimeClient: async () => null,
        releaseRealtimeClientIfIdle() {},
      },
      "@/lib/realtime/shared": {
        BOARD_EVENT: "board:changed",
        boardChannel: (projectId) => `private-project-${projectId}`,
      },
      "@/hooks/useFlag": { useFlag: () => false },
      "@/lib/flags/keys": {
        HTPR_9931_STOP_STARTUP_REFETCHES_FLAG: "htpr-9931-stop-startup-refetches",
      },
    });
    hooks.useMyTasksRealtime(6, [15], true, (trigger) => {
      reconciliations.push(trigger);
    });
    await settle();
    assert.deepEqual(reconciliations, []);
    assert.equal(intervals.size, 1);
    for (const callback of intervals.values()) callback();
    assert.deepEqual(reconciliations, ["realtime"]);
  } finally {
    cleanups.reverse().forEach((cleanup) => cleanup());
    global.clearInterval = original.clearInterval;
    global.document = original.document;
    if (original.navigatorDescriptor) {
      Object.defineProperty(global, "navigator", original.navigatorDescriptor);
    } else {
      delete global.navigator;
    }
    global.setInterval = original.setInterval;
    global.window = original.window;
  }

  assert.equal(intervals.size, 0);
});
