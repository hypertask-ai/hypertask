const watchdog = setTimeout(() => {
  console.error('Ticket client test still running after 5 minutes; open resources:', JSON.stringify(process.getActiveResourcesInfo()));
  process.exit(1);
}, 5 * 60_000);
watchdog.unref();
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const { renderToString } = require('react-dom/server');
const { hydrateRoot } = require('react-dom/client');
const { JSDOM } = require('jsdom');
const { QueryClientProvider } = require('@tanstack/react-query');
const ts = require('typescript');
require('tsx/cjs');
const root = path.resolve(__dirname, '..');
const { defaultBoardDisplay } = require('../src/lib/firstScreen/boardDisplay.ts');
function load(relative, mocks = {}) {
  const compiled = ts.transpileModule(fs.readFileSync(path.join(root, relative), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', compiled)(name => name in mocks ? { __esModule: true, ...mocks[name] } : require(name), exports);
  return exports;
}
const hydration = load('src/hooks/General/useHydrated.ts');
const state = load('src/lib/state.tsx', { '@/hooks/General/useHydrated': hydration });
const mobile = load('src/lib/contexts/mobileContext.tsx', { '@/hooks/General/useHydrated': hydration });
const flags = load('src/hooks/useFlag.tsx', {
  '@/hooks/General/useHydrated': hydration,
  '@/lib/realtime/client': { connectRealtimeClient: async () => null, releaseRealtimeClientIfIdle() {} },
  '@/lib/realtime/shared': { FEATURE_FLAGS_EVENT: 'flags', featureFlagsChannel: () => 'flags' },
});
let pathname = '/detail/project-15/7627';
const navigation = { usePathname: () => pathname, useSearchParams: () => new URLSearchParams() };
const surface = load('src/lib/firstScreen/SurfaceContext.tsx', { 'next/navigation': navigation,
  './contract': require('../src/lib/firstScreen/contract.ts') });
const atomNames = ['globalNotificationFocusAtom', 'currentUserAtom', 'currentProjectAtom', 'boardLayoutAtom', 'boardLayoutPreferenceAtom',
  'appShellRailAtom', 'appShellRailExpandedAtom', 'showQuickTipsAtom', 'showEmptyViewTabsAtom', 'hiddenViewTabIdsAtom', 'viewTabsOrderAtom',
  'tableVisibleColumnsAtom', 'tableColumnWidthsAtom', 'tableTitleWrapAtom', 'openAiChatByDefaultAtom', 'keepAiChatClosedAtom',
  'aiChatAutoOpenSuppressedAtom', 'aiChatPinnedAtom', 'aiChatSidebarWidthPxAtom', 'isAiChatSidebarModeAtom'];
const atoms = Object.fromEntries(atomNames.map(key => [key, state.atom({ key, default: null })]));
const pass = ({ children }) => children;
const empty = () => null;
const clients = [];
const Provider = load('src/utils/Providers.tsx', {
  '@/lib/firstScreen/SurfaceContext': surface,
  '@/lib/firstScreen/boardDocument': require('../src/lib/firstScreen/boardDocument.ts'),
  '@/lib/firstScreen/inboxDocument': require('../src/lib/firstScreen/inboxDocument.ts'),
  '@/lib/firstScreen/ticketShell': require('../src/lib/firstScreen/ticketShell.ts'),
  '@/lib/firstScreen/boardAdoption': load('src/lib/firstScreen/boardAdoption.ts', {
    './boardPayload': { BOARD_TASKS_KEY: (projectId, accountId) => ['boardTasks', accountId, projectId] },
    './boardDocument': require('../src/lib/firstScreen/boardDocument.ts'),
  }),
  '@/lib/firstScreen/inboxAdoption': { adoptInboxDocument() { throw Error('Shell reached inbox adoption'); } },
  '@/lib/analytics/FathomSignupCompleted': { default: empty },
  '@/lib/firstScreen/BoardDisplayMirror': { default: empty }, '@/lib/contexts/MobileViewFlagBridge': { default: empty },
  '@/store': atoms, 'next/navigation': navigation, 'react-hot-toast': { Toaster: empty }, '@/lib/contexts/mobileContext': mobile,
  '@tanstack/react-query-persist-client': { PersistQueryClientProvider: ({ client, children }) => {
    clients.push(client); return React.createElement(QueryClientProvider, { client }, children);
  } },
  '@/lib/state': state, '@/hooks/General/useAuth': { AuthProvider: pass },
  '@/lib/auth/ticketAccountSwitchSlot': { TicketAccountSwitchSlot: empty },
  '@/components/ProviderGlobal/GloablProviders': { default: pass }, '@/hooks/General/useUndo': { UndoProvider: pass },
  '@/lib/contexts/deviceContext': { DeviceProvider: pass }, '@/lib/contexts/ThemeListener': { default: empty },
  '@/lib/contexts/mobileBlockingContext': { MobileBlockingProvider: pass }, '@/lib/contexts/TourContext': { TourProvider: pass },
  '@/utils/queryPersistence': { shouldDehydratePersistedQuery: () => true }, '@/hooks/useFlag': flags,
  '@/lib/flags/definitions/htpr-7555-persist-size-once': { HTPR_7555_PERSIST_SIZE_ONCE_FLAG: 'persist-size' },
  '@/utils/queryIndexedDbPersister': { createQueryPersister: () => ({ dispose() {} }) },
  '@/utils/helperFunctions/chunkLoadRecovery': { CHUNK_RELOAD_STORAGE_KEY: 'recovery', stripChunkRecoveryParam: () => null },
}).default;
const values = { 'htpr-7627-ticket-first-screen': true, 'visible-ticket-flag': true };
const seed = { accountId: 985, flags: { accountId: 985, evaluatedAt: new Date().toISOString(), values },
  display: { version: 1, accountId: 985, timeZone: 'UTC', locale: 'en-US', boardLayout: 'table', theme: 'graphite',
    railCollapsed: true, quickTips: false, draftsFirst: false, isMobile: true,
    board: { railOn: false, showEmptyViewTabs: false, hiddenViewTabIds: {}, viewTabsOrder: {}, tableColumns: ['title'], tableWidths: {},
      tableTitleWrap: true, openChat: true, keepChatClosed: true, chatSuppressed: false, chatPinned: true, chatWidth: 517, chatSidebarMode: true } } };
function Probe() {
  const flag = flags.useFlag('visible-ticket-flag');
  const loaded = flags.useFlagLoaded('visible-ticket-flag');
  const isMobile = mobile.useMobileView();
  const rail = state.useRecoilValue(atoms.appShellRailAtom);
  const expanded = state.useRecoilValue(atoms.appShellRailExpandedAtom);
  const width = state.useRecoilValue(atoms.aiChatSidebarWidthPxAtom);
  const user = state.useRecoilValue(atoms.currentUserAtom);
  const project = state.useRecoilValue(atoms.currentProjectAtom);
  const snapshot = surface.useFirstScreenSurface(985);
  return React.createElement('output', null, JSON.stringify({ flag, loaded, isMobile, rail, expanded, width, user, project, surface: snapshot }));
}
const tree = (FlagProvider, shellSeed = seed, accountId = 985, initialIsMobile = false) => React.createElement(Provider, {
  initialIsMobile, initialIsApple: false, authenticatedUserId: accountId, shellSeed, flagProvider: FlagProvider,
}, React.createElement(Probe));
const expected = (accepted, isMobile = accepted) => ({ flag: accepted, loaded: accepted, isMobile,
  rail: accepted ? false : null, expanded: accepted ? false : null, width: accepted ? 517 : null, user: null, project: null, surface: null });
function clearClients() { for (const client of clients.splice(0)) client.clear(); }

test('both real flag readers seed flags/mobile/preferences but never route data, and reject another account', { timeout: 60_000 }, () => {
  try {
    for (const FlagProvider of [flags.FeatureFlagProvider, flags.SubscribedFeatureFlagProvider]) {
      for (const [shellSeed, accountId, accepted] of [[seed, 985, true], [seed, 6, false], [null, 985, false],
        [{ ...seed, flags: { ...seed.flags, accountId: 6 } }, 985, false]]) {
        const html = renderToString(tree(FlagProvider, shellSeed, accountId));
        const dom = new JSDOM(html);
        assert.deepEqual(JSON.parse(dom.window.document.querySelector('output').textContent), expected(accepted, false));
        const client = clients.at(-1);
        assert.equal(client.getQueryData(['feature-flags', accountId])?.['visible-ticket-flag'] === true, accepted);
        assert.ok(client.getQueryCache().getAll().every(query => query.queryKey[0] === 'feature-flags'));
        dom.window.close();
      }
    }
  } finally { clearClients(); }
});

test('HTPR-7718: both flag readers apply a first-visit seed on the first render and reject another account', () => {
  const flagSeed = { accountId: 985, evaluatedAt: new Date().toISOString(), values: { 'visible-ticket-flag': true } };
  try {
    for (const FlagProvider of [flags.FeatureFlagProvider, flags.SubscribedFeatureFlagProvider]) {
      for (const accountId of [985, 6]) {
        const dom = new JSDOM(renderToString(React.createElement(Provider, {
          initialIsMobile: true, initialIsApple: false, authenticatedUserId: 985,
          firstScreen: null, shellSeed: null, flagSeed: { ...flagSeed, accountId }, flagProvider: FlagProvider,
        }, React.createElement(Probe))));
        assert.deepEqual(JSON.parse(dom.window.document.querySelector('output').textContent), { ...expected(false, true), flag: accountId === 985, loaded: accountId === 985 });
        assert.equal(clients.at(-1).getQueryData(['feature-flags', 985])?.['visible-ticket-flag'] === true, accountId === 985);
        dom.window.close();
      }
    }
  } finally { clearClients(); }
});

test('HTPR-7718: board snapshot flags win over the first-visit fallback for both flag readers', () => {
  try {
    for (const FlagProvider of [flags.FeatureFlagProvider, flags.SubscribedFeatureFlagProvider]) {
      for (const boardFlag of [true, false]) {
        const now = new Date().toISOString();
        const firstScreen = { schemaVersion: 1, scope: { accountId: 985, route: '/project', generation: 'board-seed' },
          fetchedAt: now, now, completeness: 'complete', authorization: { outcome: 'authorized' },
          flags: { accountId: 985, evaluatedAt: now, values: { ...values, 'visible-ticket-flag': boardFlag } },
          display: seed.display, selection: { surface: 'board' },
          data: { user: { id: 985 }, projectId: 15, payload: { project: { id: 15 } },
            projects: { accountId: 985, updatedProjects: [{ id: 15 }] } } };
        const dom = new JSDOM(renderToString(React.createElement(Provider, {
          initialIsMobile: true, initialIsApple: false, authenticatedUserId: 985, firstScreen, shellSeed: null,
          flagSeed: { accountId: 985, evaluatedAt: now, values: { 'visible-ticket-flag': !boardFlag } }, flagProvider: FlagProvider,
        }, React.createElement(Probe))));
        const observed = JSON.parse(dom.window.document.querySelector('output').textContent);
        assert.equal(observed.flag, boardFlag);
        assert.equal(observed.loaded, true);
        assert.equal(clients.at(-1).getQueryData(['feature-flags', 985])['visible-ticket-flag'], boardFlag);
        dom.window.close();
      }
    }
  } finally { clearClients(); }
});

test('HTPR-7696: request device wins over a stale opposite-device ticket shell on the server', () => {
  try {
    for (const FlagProvider of [flags.FeatureFlagProvider, flags.SubscribedFeatureFlagProvider]) {
      for (const initialIsMobile of [true, false]) {
        const staleShell = { ...seed, display: { ...seed.display, isMobile: !initialIsMobile } };
        const dom = new JSDOM(renderToString(tree(FlagProvider, staleShell, 985, initialIsMobile)));
        assert.deepEqual(JSON.parse(dom.window.document.querySelector('output').textContent), expected(true, initialIsMobile));
        dom.window.close();
      }
    }
  } finally { clearClients(); }
});

test('matching shell markup hydrates in place with either flag reader, without replay on client navigation', { timeout: 60_000 }, async () => {
  for (const FlagProvider of [flags.FeatureFlagProvider, flags.SubscribedFeatureFlagProvider]) {
    for (const seeded of [true, false]) {
      pathname = seeded ? '/detail/project-15/7627' : '/project';
      const initial = seeded ? seed : null;
      const html = renderToString(tree(FlagProvider, initial, 985, seeded));
      const dom = new JSDOM(`<div id="root">${html}</div>`, { url: 'https://app.hypertask.ai/detail/project-15/7627' });
      const names = ['window', 'document', 'fetch', 'IS_REACT_ACT_ENVIRONMENT'];
      const previous = names.map(name => [name, Object.getOwnPropertyDescriptor(global, name)]);
      Object.assign(global, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
      global.fetch = async () => { throw new Error('Network disabled in this test'); };
      window.matchMedia = () => ({ matches: !seeded, addEventListener() {}, removeEventListener() {} });
      Object.defineProperty(window, 'innerWidth', { value: seeded ? 390 : 1440, configurable: true });
      const node = document.querySelector('output'), errors = [];
      let instance;
      try {
        await React.act(async () => { instance = hydrateRoot(document.getElementById('root'), tree(FlagProvider, initial, 985, seeded), {
          onRecoverableError: error => errors.push(error.message),
        }); });
        assert.deepEqual(errors, []); assert.equal(document.querySelector('output'), node);
        assert.deepEqual(JSON.parse(node.textContent), expected(seeded));
        pathname = '/detail/project-15/7628';
        await React.act(async () => instance.render(tree(FlagProvider, { ...seed, display: { ...seed.display, railCollapsed: false } }, 985, seeded)));
        assert.equal(document.querySelector('output'), node);
        assert.deepEqual(JSON.parse(node.textContent), expected(seeded));
      } finally {
        if (instance) await React.act(async () => instance.unmount());
        clearClients(); dom.window.close();
        for (const [name, descriptor] of previous) {
          if (descriptor) Object.defineProperty(global, name, descriptor); else delete global[name];
        }
      }
    }
  }
});

test('HTPR-9950: a cold server fallback seeds server data only so saved sidebar preferences survive the reload', () => {
  try {
    const now = new Date().toISOString();
    const boardDocument = display => ({ schemaVersion: 1, scope: { accountId: 985, route: '/project', generation: 'cold' },
      fetchedAt: now, now, completeness: 'complete', authorization: { outcome: 'authorized' },
      flags: { accountId: 985, evaluatedAt: now, values }, display, selection: { surface: 'table' },
      data: { user: { id: 985 }, projectId: 15, payload: { project: { id: 15 } },
        projects: { accountId: 985, updatedProjects: [{ id: 15 }] } } });
    function Sidebar() {
      return React.createElement('output', null, JSON.stringify({
        expanded: state.useRecoilValue(atoms.appShellRailExpandedAtom),
        keepClosed: state.useRecoilValue(atoms.keepAiChatClosedAtom),
        openByDefault: state.useRecoilValue(atoms.openAiChatByDefaultAtom),
        user: state.useRecoilValue(atoms.currentUserAtom),
      }));
    }
    const observe = firstScreen => {
      const dom = new JSDOM(renderToString(React.createElement(Provider, {
        initialIsMobile: false, initialIsApple: false, authenticatedUserId: 985, firstScreen, shellSeed: null,
        flagSeed: null, flagProvider: flags.FeatureFlagProvider,
      }, React.createElement(Sidebar))));
      const observed = JSON.parse(dom.window.document.querySelector('output').textContent);
      dom.window.close();
      return observed;
    };
    const fallback = defaultBoardDisplay(985);
    const saved = { ...fallback, defaulted: undefined, railCollapsed: false, board: { ...fallback.board, openChat: true } };
    assert.deepEqual(observe(boardDocument(saved)), { expanded: true, keepClosed: true, openByDefault: true, user: { id: 985 } });
    assert.deepEqual(observe(boardDocument(fallback)), { expanded: null, keepClosed: null, openByDefault: null, user: { id: 985 } });
  } finally { clearClients(); }
});
