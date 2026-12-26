const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");
const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const collectEffects = (slice, bindings) => {
  const effects = [];
  new Function("useEffect", ...Object.keys(bindings), slice)((fn) => effects.push(fn), ...Object.values(bindings));
  return effects;
};
test("empty My Tasks skips overdue counts while non-empty still fetches", async () => {
  const source = read("src/app/my-tasks/MyTasks.tsx");
  const run = async (hasTasks, nearestSnoozeUntil = null, coversAllMyTasksScopes = true) => {
    const calls = [];
    const start = source.indexOf("  useEffect(() => {\n    if ((views.length === 0");
    const endText = "    views.length,\n  ]);";
    const end = source.indexOf(endText, start) + endText.length;
    const [effect] = collectEffects(source.slice(start, end), {
      hasAnyTasks: hasTasks, nearestSnoozeUntil, coversAllMyTasksScopes, views: [{ id: 1 }], browserTimeZone: () => "UTC",
      myTasksOverdueCountsAPIRoute: "/api/my-tasks/overdue-counts", parseMyTasksViewOverdueCounts: (body) => body,
      overdueCountsFetchToken: { current: 0 }, setRemoteOverdueCounts: () => {}, dateFilterVersion: 0,
      overdueCountsVersion: 0, overdueViewsKey: "", runningTaskIdsKey: "",
      fetch: async (url) => { calls.push(url); return { ok: true, json: async () => ({ all: 0, byViewId: {} }) }; },
    });
    effect();
    await new Promise((resolve) => setImmediate(resolve));
    return calls;
  };
  assert.deepEqual(await run(false, null, true), []);
  assert.equal((await run(false, null, false)).length, 1);
  assert.equal((await run(false, "2026-12-17T00:00:00.000Z", true)).length, 1);
  assert.equal((await run(true)).length, 1);
});
test("opening a page never creates an MCP token", async () => {
  const run = async () => {
    const effects = [], calls = [], originalFetch = global.fetch, originalDocument = global.document;
    let stateCall = 0; global.document = { cookie: "" };
    global.fetch = async (url, options) => { calls.push(options?.method ?? "GET"); return { json: async () => options ? { success: true, token: "issued" } : { success: true, hasToken: false } }; };
    try {
      loadModule("src/components/Modals/McpToken/hooks/useMcpToken.ts", {
        react: { useState: (initial) => [stateCall++ === 2 ? false : initial, () => {}], useEffect: (fn) => effects.push(fn) },
        "@tanstack/react-query": { useQuery: () => ({ data: undefined }), useQueryClient: () => ({ fetchQuery: async () => ({ token: null, expiresAt: null }), setQueryData() {} }) },
        "react-hot-toast": { default: {} }, "@/lib/errors/userError": { notifyError() {} },
        "@/lib/mcp/bearerAuth": { MCP_TOKEN_MASK: "***", readMcpTokenCookieValue: () => null },
      }).useMcpToken();
      effects.forEach((effect) => effect());
      await new Promise((resolve) => setImmediate(resolve));
      return calls;
    } finally { global.fetch = originalFetch; if (originalDocument === undefined) delete global.document; else global.document = originalDocument; }
  };
  assert.deepEqual(await run(), []);
});
test("overlays share one board pointer query key and stale time", () => {
  let pointer, overlay;
  const Pointer = loadModule("src/components/PageComponents/Kanban/KanbanSectionComponents/FirstTaskPointer.tsx", {
    react: { useEffect() {}, default: {} }, "react/jsx-runtime": { jsx: () => null, jsxs: () => null },
    "@tanstack/react-query": { useQuery: (options) => { pointer = options; return { data: null, isPending: false }; }, useQueryClient: () => ({}) },
    "@/lib/contexts/deviceContext": { useDeviceContext: () => false }, "@/lib/state": { useSetRecoilState: () => () => {} },
    "@/lib/utils/keyboardShortcuts": { getShortcutDisplay: () => [] }, "@/models/enums": { CommandMode: {} }, "@/store": {},
  }).default;
  Pointer({ projectId: 7, sectionId: 10, sectionIndex: 0, taskIds: [], ready: true, writable: true, filtered: true });
  const { useConnectAgentOverlay } = loadModule("src/hooks/useConnectAgentOverlay.ts", {
    "@tanstack/react-query": { useQuery: (options) => { overlay = options; return { data: null, isPending: false, isError: false, isFetching: false }; }, useQueryClient: () => ({}) },
  });
  useConnectAgentOverlay(7, 6);
  assert.deepEqual(pointer.queryKey, ["first-task-pointer", 7]);
  assert.deepEqual(overlay.queryKey, pointer.queryKey);
  assert.equal(pointer.staleTime, 30000);
  assert.equal(overlay.staleTime, 30000);
});
