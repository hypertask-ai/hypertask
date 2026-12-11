const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { JSDOM } = require("jsdom");
const { createRoot } = require("react-dom/client");
const { renderToString } = require("react-dom/server");
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule } = require("./helpers/loadModule.cjs");

const noop = () => null;
const pass = ({ children }) => children;
const toasts = [];
const toast = (message) => {
  toasts.push(message);
  return `toast-${toasts.length}`;
};
toast.dismiss = () => {};
const hotToast = { default: toast, toast, Toaster: noop };

const MobileViewContext = React.createContext(false);
const mobile = { default: pass, MobileViewProvider: pass, MobileViewContext };

const undoModule = loadModule("src/hooks/General/useUndo.tsx", {
  "@/utils/undoActions": { default: {} },
  "@/components/undoToast": {
    MOBILE_UNDO_ACTION_WINDOW_MS: 6000,
    UNDO_ACTION_WINDOW_MS: 10000,
    UndoToaster: () => "toast-id",
  },
  "react-hot-toast": hotToast,
  "@/lib/errors/userError": { notifyError() {} },
  "@/lib/contexts/mobileContext": mobile,
});

const Provider = loadModule("src/utils/Providers.tsx", {
  "@/lib/firstScreen/SurfaceContext": { FirstScreenSurfaceProvider: pass },
  "@/lib/firstScreen/boardDocument": { getBoardDocument: () => null },
  "@/lib/firstScreen/boardAdoption": { adoptBoardDocument() {}, excludeBoardDocumentRestore: (restored) => restored },
  "@/lib/firstScreen/inboxDocument": { getInboxDocument: () => null },
  "@/lib/firstScreen/inboxAdoption": { adoptInboxDocument() {}, excludeInboxDocumentRestore: (restored) => restored },
  "@/lib/firstScreen/ticketShell": { getTicketShellSeed: () => null },
  "@/lib/firstScreen/boardDisplay": { enforcedDisplaySeeder: () => null, legacyDisplaySeeder: () => null },
  "@/lib/firstScreen/BoardDisplayMirror": { default: noop },
  "@/lib/analytics/FathomSignupCompleted": { default: noop },
  "@/lib/contexts/MobileViewFlagBridge": { default: noop },
  "@/store": {},
  "next/navigation": { usePathname: () => "/share" },
  "react-hot-toast": hotToast,
  "@/lib/contexts/mobileContext": mobile,
  "@tanstack/react-query": { QueryClient, QueryClientProvider },
  "@tanstack/react-query-persist-client": {
    PersistQueryClientProvider: ({ client, children }) =>
      React.createElement(QueryClientProvider, { client }, children),
  },
  "@/lib/state": { StateRoot: pass },
  "@/lib/auth/ticketAccountSwitchSlot": { TicketAccountSwitchSlot: noop },
  "@/hooks/General/useAuth": { AuthProvider: pass },
  "@/components/ProviderGlobal/GloablProviders": { default: pass },
  "@/hooks/General/useUndo": undoModule,
  "@/lib/contexts/deviceContext": { DeviceProvider: pass },
  "@/lib/contexts/ThemeListener": { default: noop },
  "@/lib/contexts/mobileBlockingContext": { MobileBlockingProvider: pass },
  "@/lib/contexts/TourContext": { TourProvider: pass },
  "@/utils/queryPersistence": { shouldDehydratePersistedQuery: () => true },
  "@/hooks/useFlag": { useFlag: () => false, FeatureFlagProvider: pass, featureFlagsQueryKey: () => ["flags"] },
  "@/lib/flags/keys": { HTPR_9961_DISPLAY_TYPE_BOUNDARY_FLAG: "htpr-9961-display-type-boundary" },
  "@/utils/queryIndexedDbPersister": {
    createQueryPersister: () => ({ dispose() {}, restoreClient: async () => null }),
  },
  "@/utils/helperFunctions/chunkLoadRecovery": {
    CHUNK_RELOAD_STORAGE_KEY: "ht-root-reload",
    stripChunkRecoveryParam: () => null,
  },
}).default;

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const shareStubs = { "@/hooks/General/useUndo": undoModule };

const ShareLayout = loadModule("src/app/share/layout.tsx", shareStubs).default;

async function mountPublicShare(t) {
  const dom = new JSDOM("<div id='root'></div>", { url: "https://app.hypertask.ai/share?id=abc" });
  const previous = {};
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    KeyboardEvent: dom.window.KeyboardEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    previous[key] = global[key];
    global[key] = value;
  }

  const observed = { current: null };
  function Probe() {
    observed.current = undoModule.useUndoContext();
    return null;
  }

  const app = createRoot(dom.window.document.getElementById("root"));
  t.after(async () => {
    await React.act(async () => app.unmount());
    dom.window.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete global[key];
      else global[key] = value;
    }
  });

  await React.act(async () => {
    app.render(
      React.createElement(
        Provider,
        { initialIsMobile: false, initialIsApple: false, authenticatedUserId: null },
        React.createElement(ShareLayout, null, React.createElement(Probe)),
      ),
    );
  });

  return { dom, observed };
}

test("the share layout renders a client component instead of calling a client function", () => {
  const layoutSource = read("src/app/share/layout.tsx");
  const providerPath = path.join(root, "src/app/share/ReadOnlyUndoProvider.tsx");
  assert.equal(
    fs.existsSync(providerPath),
    true,
    "expected public share layout to mount ReadOnlyUndoProvider",
  );
  const providerSource = fs.readFileSync(providerPath, "utf8");
  const ReadOnlyUndoProvider = loadModule(
    "src/app/share/ReadOnlyUndoProvider.tsx",
    shareStubs,
  ).default;
  assert.match(layoutSource, /<ReadOnlyUndoProvider>/);
  assert.doesNotMatch(layoutSource, /readOnlyUndoScope/);
  assert.match(providerSource, /^"use client";/);
  assert.equal(typeof ReadOnlyUndoProvider, "function");
});

test("a public share page mounts with a read-only undo context", async (t) => {
  toasts.length = 0;
  const { observed } = await mountPublicShare(t);
  assert.deepEqual(observed.current.undoData, []);
  assert.equal(await observed.current.undoLatest(), false);
  assert.deepEqual(toasts, []);
});

test("a public share page leaves Ctrl+Z alone and shows no undo toast", async (t) => {
  toasts.length = 0;
  const { dom } = await mountPublicShare(t);
  const event = new dom.window.KeyboardEvent("keydown", {
    key: "z",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await React.act(async () => {
    dom.window.document.dispatchEvent(event);
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(event.defaultPrevented, false);
  assert.deepEqual(toasts, []);
});

test("useUndoContext still throws outside an UndoProvider", () => {
  function Orphan() {
    undoModule.useUndoContext();
    return null;
  }
  assert.throws(
    () => renderToString(React.createElement(Orphan)),
    /useUndoContext must be used within an UndoProvider/,
  );
});
