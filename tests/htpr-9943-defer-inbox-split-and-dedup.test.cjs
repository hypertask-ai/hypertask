const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const { definitions } = require("./helpers/flag-files.cjs");
const FLAG = "htpr-9943-defer-inbox-split-and-dedup";
const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const flagKeys = { HTPR_9921_DEDUPE_API_STORMS_FLAG: "htpr-9921-dedupe-api-storms", HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG: "htpr-9937-batch-realtime-zero-dups", HTPR_9943_DEFER_INBOX_SPLIT_AND_DEDUP_FLAG: FLAG };
const collectEffects = (slice, bindings) => {
  const effects = [];
  new Function("useEffect", ...Object.keys(bindings), slice)((fn) => effects.push(fn), ...Object.values(bindings));
  return effects;
};
test("flag registers as an owner and QA improvement and stubFlags accepts it", async () => {
  const definition = definitions().find((entry) => entry.key === FLAG);
  assert.deepEqual({ kind: definition.kind, mode: definition.defaultMode, shippedOn: definition.shippedOn, risk: definition.releaseRisk.risk }, { kind: "improvement", mode: "OWNER_AND_QA", shippedOn: "2026-12-16", risk: "small" });
  assert.equal(await stubFlags({ [FLAG]: true }).isFeatureEnabled(FLAG), true);
});
test("inbox split preload waits until the defer flag is off", () => {
  const source = read("src/app/inbox/Inbox.tsx");
  const start = source.indexOf("  useEffect(() => {\n    if (!deferInboxSplit)");
  const endText = "  }, [deferInboxSplit]);", end = source.indexOf(endText, start) + endText.length;
  const calls = [];
  const [effect] = collectEffects(source.slice(start, end), {
    deferInboxSplit: true,
    loadInboxSplit: () => { calls.push("split"); return Promise.resolve(); },
  });
  effect();
  assert.deepEqual(calls, []);
});
test("empty My Tasks skips overdue counts while non-empty still fetches", async () => {
  const source = read("src/app/my-tasks/MyTasks.tsx");
  const run = async (flagOn, hasTasks, nearestSnoozeUntil = null, coversAllMyTasksScopes = true) => {
    const calls = [];
    const start = source.indexOf("  useEffect(() => {\n    if (deferInboxAndFinalDups");
    const endText = "    deferInboxAndFinalDups,\n  ]);";
    const end = source.indexOf(endText, start) + endText.length;
    const [effect] = collectEffects(source.slice(start, end), {
      deferInboxAndFinalDups: flagOn, hasAnyTasks: hasTasks, nearestSnoozeUntil, coversAllMyTasksScopes, views: [{ id: 1 }], browserTimeZone: () => "UTC",
      myTasksOverdueCountsAPIRoute: "/api/my-tasks/overdue-counts", parseMyTasksViewOverdueCounts: (body) => body,
      overdueCountsFetchToken: { current: 0 }, setRemoteOverdueCounts: () => {}, dateFilterVersion: 0,
      overdueCountsVersion: 0, overdueViewsKey: "", runningTaskIdsKey: "",
      fetch: async (url) => { calls.push(url); return { ok: true, json: async () => ({ all: 0, byViewId: {} }) }; },
    });
    effect();
    await new Promise((resolve) => setImmediate(resolve));
    return calls;
  };
  assert.deepEqual(await run(true, false, null, true), []);
  assert.equal((await run(true, false, null, false)).length, 1);
  assert.equal((await run(true, false, "2026-12-17T00:00:00.000Z", true)).length, 1);
  assert.equal((await run(true, true)).length, 1);
  assert.equal((await run(false, false)).length, 1);
});
test("passive MCP token creation is skipped when the defer flag is on", async () => {
  const run = async (flagOn) => {
    const effects = [], calls = [], originalFetch = global.fetch, originalDocument = global.document;
    let stateCall = 0; global.document = { cookie: "" };
    global.fetch = async (url, options) => { calls.push(options?.method ?? "GET"); return { json: async () => options ? { success: true, token: "issued" } : { success: true, hasToken: false } }; };
    try {
      loadModule("src/components/Modals/McpToken/hooks/useMcpToken.ts", {
        react: { useState: (initial) => [stateCall++ === 2 ? false : initial, () => {}], useEffect: (fn) => effects.push(fn) },
        "@tanstack/react-query": { useQuery: () => ({ data: undefined }), useQueryClient: () => ({ fetchQuery: async () => ({ token: null, expiresAt: null }), setQueryData() {} }) },
        "next/navigation": { usePathname: () => "/project/15" }, "react-hot-toast": { default: {} }, "@/lib/errors/userError": { notifyError() {} },
        "@/lib/mcp/bearerAuth": { MCP_TOKEN_MASK: "***", readMcpTokenCookieValue: () => null },
        "@/hooks/useFlag": { useFlag: (key) => key === FLAG ? flagOn : key === "htpr-9921-dedupe-api-storms" },
        "@/lib/flags/keys": flagKeys,
      }).useMcpToken();
      effects.forEach((effect) => effect());
      await new Promise((resolve) => setImmediate(resolve));
      return calls;
    } finally { global.fetch = originalFetch; if (originalDocument === undefined) delete global.document; else global.document = originalDocument; }
  };
  assert.deepEqual(await run(true), []);
  assert.deepEqual(await run(false), ["POST"]);
});
test("flag on shares one board pointer query key and stale time across overlays", () => {
  let pointer, overlay;
  const flag = { "@/hooks/useFlag": { useFlag: (key) => key === FLAG }, "@/lib/flags/keys": flagKeys };
  const Pointer = loadModule("src/components/PageComponents/Kanban/KanbanSectionComponents/FirstTaskPointer.tsx", {
    react: { useEffect() {}, default: {} }, "react/jsx-runtime": { jsx: () => null, jsxs: () => null },
    "@tanstack/react-query": { useQuery: (options) => { pointer = options; return { data: null, isPending: false }; }, useQueryClient: () => ({}) },
    ...flag, "@/lib/contexts/deviceContext": { useDeviceContext: () => false }, "@/lib/state": { useSetRecoilState: () => () => {} },
    "@/lib/utils/keyboardShortcuts": { getShortcutDisplay: () => [] }, "@/models/enums": { CommandMode: {} }, "@/store": {},
  }).default;
  Pointer({ projectId: 7, sectionId: 10, sectionIndex: 0, taskIds: [], ready: true, writable: true, filtered: true });
  const { useConnectAgentOverlay } = loadModule("src/hooks/useConnectAgentOverlay.ts", {
    "@tanstack/react-query": { useQuery: (options) => { overlay = options; return { data: null, isPending: false, isError: false, isFetching: false }; }, useQueryClient: () => ({}) },
    ...flag,
  });
  useConnectAgentOverlay(7, 6);
  assert.deepEqual(pointer.queryKey, ["first-task-pointer", 7]);
  assert.deepEqual(overlay.queryKey, pointer.queryKey);
  assert.equal(pointer.staleTime, 30000);
  assert.equal(overlay.staleTime, 30000);
});
