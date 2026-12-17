const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { JSDOM } = require("jsdom");
const { loadModule: load } = require("./helpers/loadModule.cjs");

function controlsStubs(overrides = {}) {
  return {
    "@/components/Modals/McpToken/hooks/useMcpToken": { useMcpToken: () => ({ clearToken() {} }) },
    "@/components/Modals/McpToken/hooks/useMcpConnections": { useMcpConnections: () => ({ revokePageMcpToken() {}, handleRevokeAll() {} }) },
    "@/lib/mcp/bearerAuth": { isUsableMcpBearerToken: () => true },
    "@/utils/undoActions/helperFuncs": { cn: (...parts) => parts.filter(Boolean).join(" ") },
    "react-hot-toast": { default: { success() {} } },
    "@/lib/errors/userError": { notifyError() {} },
    ...overrides,
  };
}

test("settings revoke calls revokePageMcpToken and passes clearToken without confirm", () => {
  const calls = [];
  let confirms = 0;
  const originalConfirm = global.confirm;
  global.confirm = () => { confirms++; return true; };
  try {
    const mod = load("src/components/Modals/Settings/McpTokenControls.tsx", controlsStubs({
      "@/components/Modals/McpToken/hooks/useMcpToken": {
        useMcpToken: () => ({ clearToken: () => calls.push("clear") }),
      },
      "@/components/Modals/McpToken/hooks/useMcpConnections": {
        useMcpConnections: () => ({
          revokePageMcpToken: onSuccess => { calls.push("revoke"); onSuccess?.(); },
          handleRevokeAll: () => calls.push("confirm-route"),
        }),
      },
    }));
    mod.useSettingsMcpToken().revokeToken();
  } finally {
    global.confirm = originalConfirm;
  }
  assert.deepEqual(calls, ["revoke", "clear"]);
  assert.equal(confirms, 0);
});

test("revoke button disables and shows progress while revoking", () => {
  const { default: McpTokenControls } = load("src/components/Modals/Settings/McpTokenControls.tsx", controlsStubs());
  const props = {
    expiresAt: null,
    isGenerating: false,
    isLoading: false,
    onGenerate() {},
    onRevoke() {},
    token: "tok",
  };
  const revoking = renderToStaticMarkup(React.createElement(McpTokenControls, { ...props, isRevoking: true }));
  assert.match(revoking, /<button[^>]*disabled=""[^>]*>Revoking<\/button>/);
  const idle = renderToStaticMarkup(React.createElement(McpTokenControls, props));
  assert.match(idle, />Revoke<\/button>/);
  assert.doesNotMatch(idle, /Revoking/);
});

test("clearToken stops auto-regeneration and clears token state and cookie", async t => {
  const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "https://fixture.test/settings/mcp", pretendToBeVisual: true });
  const previous = {
    window: global.window,
    document: global.document,
    fetch: global.fetch,
    IS_REACT_ACT_ENVIRONMENT: global.IS_REACT_ACT_ENVIRONMENT,
  };
  Object.assign(global, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  dom.window.document.cookie = "mcp_token=existing; path=/";
  const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
  const { createRoot } = require("react-dom/client");
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const calls = [];
  global.fetch = async (url, options) => {
    const method = options?.method ?? "GET";
    calls.push(method);
    return {
      ok: true,
      json: async () => (method === "GET" ? { success: true, hasToken: true, expiresAt: null } : { success: true, token: "regenerated" }),
    };
  };
  const { useMcpToken } = load("src/components/Modals/McpToken/hooks/useMcpToken.ts", {
    "@/hooks/useFlag": { useFlag: () => true, useFlagReady: () => true },
    "@/lib/flags/keys": {
      HTPR_9921_DEDUPE_API_STORMS_FLAG: "htpr-9921-dedupe-api-storms",
      HTPR_9937_BATCH_REALTIME_ZERO_DUPS_FLAG: "htpr-9937-batch-realtime-zero-dups",
      HTPR_9943_DEFER_INBOX_SPLIT_AND_DEDUP_FLAG: "htpr-9943-defer-inbox-split-and-dedup",
    },
    "next/navigation": { usePathname: () => "/settings/mcp" },
    "react-hot-toast": { default: { success() {}, error() {} } },
    "@/lib/errors/userError": { notifyError() {} },
    "@/lib/mcp/bearerAuth": { MCP_TOKEN_MASK: "***", readMcpTokenCookieValue: () => null },
  });
  let state;
  const Hook = () => {
    state = useMcpToken();
    return null;
  };
  const container = dom.window.document.getElementById("root");
  const root = createRoot(container);
  try {
    await React.act(async () => {
      root.render(React.createElement(QueryClientProvider, { client: queryClient }, React.createElement(Hook)));
    });
    for (let i = 0; i < 20 && state?.token !== "***"; i++) {
      await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    }
    assert.equal(state.token, "***");
    assert.equal(state.isLoading, false);
    assert.deepEqual(calls, ["GET"]);

    await React.act(async () => {
      state.clearToken();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    assert.equal(state.token, null);
    assert.equal(state.expiresAt, null);
    assert.deepEqual(queryClient.getQueryData(["mcp-token"]), { token: null, expiresAt: null });
    assert.doesNotMatch(dom.window.document.cookie, /mcp_token=/);
    assert.deepEqual(calls, ["GET"]);
  } finally {
    await React.act(async () => root.unmount());
    queryClient.clear();
    Object.assign(global, previous);
    dom.window.close();
  }
});
