const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { QueryClient, QueryObserver } = require("@tanstack/react-query");
const react = { useState: value => [value, () => {}], useEffect() {}, useMemo: fn => fn(), useRef: current => ({ current }), useCallback: fn => fn };
function load(file, mocks = {}) {
  const js = ts.transpileModule(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const exports = {};
  new Function("require", "exports", js)(name => {
    if (name in mocks) return mocks[name];
    if (name === "react") return react;
    if (name === "@/hooks/useFlag") return { useFlag: () => true, useFlagReady: () => true };
    if (name.startsWith("@/lib/flags/definitions/")) return {};
    return require(name);
  }, exports);
  return exports;
}
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
test("simultaneous token mounts and ensures share one GET and POST; warm ensures reuse the token", async t => {
  const queryClient = client(), observers = [], counts = { GET: 0, POST: 0 };
  const original = { fetch: global.fetch, document: global.document };
  global.document = { cookie: "" };
  global.fetch = async (_, options) => { counts[options?.method ?? "GET"]++; await new Promise(resolve => setImmediate(resolve)); return { json: async () => options ? { success: true, token: "issued" } : { success: true, hasToken: false } }; };
  t.after(() => { observers.forEach(fn => fn()); queryClient.clear(); Object.assign(global, original); });
  const tokens = load("src/components/Modals/McpToken/hooks/useMcpToken.ts", {
    "@tanstack/react-query": { useQueryClient: () => queryClient, useQuery: options => { const observer = new QueryObserver(queryClient, options); observers.push(observer.subscribe(() => {})); return observer.getCurrentResult(); } },
    "next/navigation": { usePathname: () => "/detail" }, "react-hot-toast": { default: {} },
    "@/lib/mcp/bearerAuth": { MCP_TOKEN_MASK: "***", readMcpTokenCookieValue: () => null },
  });
  for (let i = 0; i < 4; i++) tokens.useMcpToken();
  assert.deepEqual(await Promise.all(Array.from({ length: 4 }, () => tokens.ensureMcpToken(queryClient))), ["issued", "issued", "issued", "issued"]);
  assert.equal(await tokens.ensureMcpToken(queryClient), "issued");
  assert.deepEqual(counts, { GET: 1, POST: 1 });
});
test("mention hooks do not request tokens until a valid submission, including image generation", async t => {
  let ensures = 0, requests = 0;
  const original = global.fetch;
  global.fetch = async () => { requests++; return { ok: true }; };
  t.after(() => { global.fetch = original; });
  const { useHyperMention } = load("src/hooks/MultiPages/Tasks/useHyperMention.ts", {
    "@/components/Modals/McpToken/hooks/useMcpToken": { useMcpToken: (auto, enabled) => { assert.equal(auto, false); assert.equal(enabled, false); return {}; }, ensureMcpToken: async () => { ensures++; return "issued"; } },
    "@tanstack/react-query": { useQueryClient: () => ({}) }, "@/lib/byokSelectedProviderGate": { hasHaikuByokProviderFlags: () => false },
    "@/hooks/useAiDefaultModelContext": { useAiDefaultModelContext: () => ({}) }, "@/hooks/General/useCurrentBoardBilling": { useCurrentBoardBilling: () => ({}) },
    "@/lib/aiModelOptions": { getDefaultAiModelOptionForPlan: () => ({}) }, "@/lib/mcp/bearerAuth": { mcpAuthorizationHeaders: () => ({}) },
    "@/utils/helperFunctions/helperFunctions": { processImagesForHyperMention: async () => [] }, "react-hot-toast": { error() {} },
  });
  const hook = useHyperMention();
  assert.equal(ensures, 0);
  await hook.postImageGeneration("Create", { taskId: 0 });
  assert.equal(ensures, 0);
  await hook.postHyperMention("Comment", "Create", { text: "@HyperAI", taskIds: [42] });
  await hook.postImageGeneration("Create", { text: "@HyperAI", taskId: 42 });
  assert.equal(ensures, 2); assert.equal(requests, 2);
});
test("chat switches read and update the shared full preferences cache without losing other fields", () => {
  const queryClient = client(), key = ["user-preferences"], reads = [];
  queryClient.setQueryData(key, { playGifs: true, aiChatOpenTickets: false });
  const prefs = load("src/hooks/General/useAiChatOpenPreferences.ts", {
    "@tanstack/react-query": { useQueryClient: () => queryClient, useQuery: options => { assert.deepEqual(options.queryKey, key); assert.deepEqual(options.select(queryClient.getQueryData(key)), { aiChatOpenTickets: false }); return {}; } },
    "@/lib/state": { useRecoilValue: () => ({ id: 985 }), useRecoilState: () => [{}, () => {}] }, "@/store": {},
    "./useHydrated": { useHydrated: () => true }, "./useGetUserPreferences": { USER_PREFERENCES_QUERY_KEY: key, useGetUserPreferences: queryKey => { reads.push(queryKey); return {}; } },
    "@/lib/aiChat/autoOpenPreferences": { AI_CHAT_AUTO_OPEN_DEFAULTS: {}, AI_CHAT_AUTO_OPEN_KEYS: ["aiChatOpenTickets"], readLocalAiChatAutoOpenPreferences: () => ({}) }, axios: { post: async () => {} },
  });
  prefs.useAiChatOpenPreferences().setPreference("aiChatOpenTickets", true); prefs.useSyncAiChatOpenPreferences();
  assert.ok(reads.every(value => value === key)); assert.deepEqual(queryClient.getQueryData(key), { playGifs: true, aiChatOpenTickets: true }); queryClient.clear();
});
test("team provider remounts reuse settings while invalidation still fetches changes", async t => {
  const queryClient = client(), observers = []; let calls = 0;
  t.after(() => { observers.forEach(fn => fn()); queryClient.clear(); });
  const { useTeamAiProviders } = load("src/hooks/useTeamAiProviders.ts", {
    "@tanstack/react-query": { useQuery: options => { assert.ok(options.staleTime > 0); assert.equal(options.refetchOnWindowFocus, false); const observer = new QueryObserver(queryClient, options); observers.push(observer.subscribe(() => {})); return observer.getCurrentResult(); } },
    axios: { get: async () => { calls++; return { data: { providers: [] } }; } }, "@/lib/aiProviders": { AI_PROVIDERS: [], enabledProvidersForTeam: () => [] },
  });
  useTeamAiProviders("team"); await new Promise(resolve => setImmediate(resolve)); useTeamAiProviders("team");
  assert.equal(calls, 1); await queryClient.invalidateQueries({ queryKey: ["teamAiProviders", "team"] }); assert.equal(calls, 2);
});
test("Hyper lookup coalesces pending reads, expires after five minutes, and retries errors", async t => {
  let calls = 0, fail = false, now = 1000; const original = Date.now;
  Date.now = () => now; t.after(() => { Date.now = original; });
  const { getHyperUser } = load("src/utils/controllers/users/getHyper.ts", { "@/lib/prisma": { user: { findFirst: async options => { calls++; assert.equal(options.select.id, true); if (fail) throw new Error("db"); return { id: 332 }; } } } });
  assert.deepEqual(await Promise.all([getHyperUser(), getHyperUser()]), [{ id: 332 }, { id: 332 }]);
  await getHyperUser(); assert.equal(calls, 1); now += 300001; fail = true;
  await assert.rejects(getHyperUser(), /db/); fail = false; await getHyperUser(); assert.equal(calls, 3);
});
test("embed focus subscriptions remove window, iframe and polling listeners on cleanup", t => {
  const original = { window: global.window, document: global.document, setInterval: global.setInterval, clearInterval: global.clearInterval };
  const listeners = new Set(), frameListeners = new Set(); let poll, cleared = false, focuses = 0;
  const frame = { addEventListener: (_, fn) => frameListeners.add(fn), removeEventListener: (_, fn) => frameListeners.delete(fn) };
  global.window = { addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn) };
  global.document = { getElementsByTagName: () => [frame] }; global.setInterval = fn => { poll = fn; return 1; }; global.clearInterval = () => { cleared = true; };
  t.after(() => Object.assign(global, original));
  const { onWindowFocus } = load("src/hooks/Task Detail/usePreventEmbedReload.ts").usePreventFigmaReload();
  const cleanup = onWindowFocus(() => focuses++); poll(); frameListeners.forEach(fn => fn()); listeners.forEach(fn => fn()); assert.equal(focuses, 0);
  listeners.forEach(fn => fn()); assert.equal(focuses, 1); cleanup();
  assert.equal(listeners.size, 0); assert.equal(frameListeners.size, 0); assert.equal(cleared, true);
});
