const assert = require('node:assert/strict');
const test = require('node:test');
const React = require('react');
const { QueryClientProvider } = require('@tanstack/react-query');
const { renderToString } = require('react-dom/server');
const { JSDOM } = require('jsdom');
const { loadModule } = require('./helpers/loadModule.cjs');

const noop = () => null;
const pass = ({ children }) => children;
const navigation = { usePathname: () => '/project', useSearchParams: () => new URLSearchParams() };
const hydration = { useHydrated: () => false };
const state = loadModule('src/lib/state.tsx', { '@/hooks/General/useHydrated': hydration });
const mobile = loadModule('src/lib/contexts/mobileContext.tsx', { '@/hooks/General/useHydrated': hydration });
const surface = loadModule('src/lib/firstScreen/SurfaceContext.tsx', { 'next/navigation': navigation });
const flagHooks = loadModule('src/hooks/useFlag.tsx', {
  '@/hooks/General/useHydrated': hydration,
  '@/lib/realtime/client': { connectRealtimeClient: async () => null, releaseRealtimeClientIfIdle() {} },
  '@/lib/realtime/shared': { FEATURE_FLAGS_EVENT: 'flags', featureFlagsChannel: () => 'flags' },
});
const { persistAtom } = state.recoilPersist();
const { defaultBoardDisplay, parseBoardDisplay, isSavedCookieDisplay } = loadModule('src/lib/firstScreen/boardDisplay.ts');
const { DEFAULT_TABLE_COLUMNS } = loadModule('src/utils/helperFunctions/Views/TableColumnsHelperFunctions.ts');

const SAVED = {
  boardLayoutPreferenceAtom: 'table', appShellRailAtom: true, appShellRailExpandedAtom: true, showQuickTipsAtom: false,
  showEmptyViewTabsAtom: true, hiddenViewTabIdsAtom: { '12': true }, viewTabsOrderAtom: { '0': ['12'] },
  tableVisibleColumnsAtom: ['title'], tableColumnWidthsAtom: { title: 240 }, tableTitleWrapAtom: false,
  keepAiChatClosedAtom: true, openAiChatByDefaultAtom: true, aiChatAutoOpenSuppressedAtom: false, aiChatPinnedAtom: false,
  aiChatSidebarWidthPxAtom: 640, isAiChatSidebarModeAtom: true,
};
const PERSISTED = Object.keys(SAVED);
const atoms = Object.fromEntries(PERSISTED.map(key => [key, state.atom({ key, default: SAVED[key], effects_UNSTABLE: [persistAtom] })]));
for (const key of ['currentUserAtom', 'currentProjectAtom', 'boardLayoutAtom', 'globalNotificationFocusAtom']) {
  atoms[key] = state.atom({ key, default: null });
}
const clients = [];
const Provider = loadModule('src/utils/Providers.tsx', {
  '@/lib/firstScreen/SurfaceContext': surface,
  '@/lib/firstScreen/boardAdoption': { adoptBoardDocument() {}, excludeBoardDocumentRestore: restored => restored },
  '@/lib/firstScreen/inboxAdoption': { adoptInboxDocument() {}, excludeInboxDocumentRestore: restored => restored },
  '@/lib/analytics/FathomSignupCompleted': { default: noop }, '@/lib/firstScreen/BoardDisplayMirror': { default: noop },
  '@/lib/contexts/MobileViewFlagBridge': { default: noop }, '@/store': atoms, 'next/navigation': navigation,
  'react-hot-toast': { Toaster: noop }, '@/lib/contexts/mobileContext': mobile,
  '@tanstack/react-query-persist-client': { PersistQueryClientProvider: ({ client, children }) => {
    clients.push(client); return React.createElement(QueryClientProvider, { client }, children);
  } },
  '@/lib/state': state, '@/hooks/General/useAuth': { AuthProvider: pass },
  '@/lib/auth/ticketAccountSwitchSlot': { TicketAccountSwitchSlot: noop }, '@/components/ProviderGlobal/GloablProviders': { default: pass },
  '@/hooks/General/useUndo': { UndoProvider: pass }, '@/lib/contexts/deviceContext': { DeviceProvider: pass },
  '@/lib/contexts/ThemeListener': { default: noop }, '@/lib/contexts/mobileBlockingContext': { MobileBlockingProvider: pass },
  '@/lib/contexts/TourContext': { TourProvider: pass }, '@/utils/queryPersistence': { shouldDehydratePersistedQuery: () => true },
  '@/hooks/useFlag': flagHooks,
  '@/utils/queryIndexedDbPersister': { createQueryPersister: () => ({ dispose() {} }) },
  '@/utils/helperFunctions/chunkLoadRecovery': { CHUNK_RELOAD_STORAGE_KEY: 'recovery', stripChunkRecoveryParam: () => null },
}).default;

const now = '2026-01-01T00:00:00.000Z';
const GATED = { 'htpr-9961-display-type-boundary': true };
const flags = (values = {}) => ({ accountId: 985, evaluatedAt: now, values });
const boardDocument = (display, values) => ({ schemaVersion: 1, buildVersion: 'test', scope: { accountId: 985, route: '/project', generation: 'g' },
  authorization: { outcome: 'authorized', checkedAt: now }, fetchedAt: now, now, display, flags: flags(values), completeness: 'complete',
  projectsCompleteness: 'active-board-only', selection: { view: null, surface: 'board', split: null, focus: null },
  data: { user: { id: 985 }, projectId: 15, payload: { project: { id: 15 } },
    projects: { accountId: 985, updatedProjects: [{ id: 15 }] } } });
const inboxDocument = (display, values) => ({ schemaVersion: 1, buildVersion: 'test', scope: { accountId: 985, route: '/inbox', generation: 'g' },
  authorization: { outcome: 'authorized', checkedAt: now }, fetchedAt: now, now, display, flags: flags(values), completeness: 'complete',
  projectsCompleteness: 'active-board-only', selection: { view: null, surface: null, split: 0, focus: null },
  data: { user: { id: 985 }, drafts: [], displayAvatar: 'Show', counts: { all: 0, unseen: 0 }, isInboxZero: false, zeroImage: null,
    nudge: { visible: false, pushDenied: false },
    payload: { accountId: 985, notifications: [], drafts: [], splitsNoImportant: false, showImportantSplit: false,
      structuredData: { data: [[]], tabs: [] } } } });

function Probe() {
  const observed = Object.fromEntries(PERSISTED.map(key => [key, state.useRecoilValue(atoms[key])]));
  observed.user = state.useRecoilValue(atoms.currentUserAtom);
  return React.createElement('output', null, JSON.stringify(observed));
}
const observe = firstScreen => {
  try {
    const dom = new JSDOM(renderToString(React.createElement(Provider, { initialIsMobile: false, initialIsApple: false,
      authenticatedUserId: 985, firstScreen, shellSeed: null, flagSeed: null }, React.createElement(Probe))));
    const observed = JSON.parse(dom.window.document.querySelector('output').textContent);
    dom.window.close();
    return observed;
  } finally {
    while (clients.length) clients.pop().clear();
  }
};
const pick = source => Object.fromEntries(PERSISTED.map(key => [key, source[key]]));

const COOKIE = { version: 1, accountId: 985, timeZone: 'UTC', locale: 'en-US', boardLayout: 'board', theme: 'porcelain',
  railCollapsed: false, quickTips: true, draftsFirst: false, isMobile: false,
  board: { railOn: false, showEmptyViewTabs: false, hiddenViewTabIds: {}, viewTabsOrder: {}, tableColumns: DEFAULT_TABLE_COLUMNS,
    tableWidths: {}, tableTitleWrap: true, openChat: false, keepChatClosed: true, chatSuppressed: false, chatPinned: false } };

test('a returning user keeps every saved preference when the board renders from the server fallback', () => {
  const observed = observe(boardDocument(defaultBoardDisplay(985), GATED));
  assert.deepEqual(pick(observed), SAVED);
  assert.deepEqual(observed.user, { id: 985 });
});

test('a returning user keeps every saved preference when the inbox renders from the server fallback', () => {
  const observed = observe(inboxDocument(defaultBoardDisplay(985), GATED));
  assert.deepEqual(pick(observed), SAVED);
  assert.deepEqual(observed.user, { id: 985 });
});

test('with the flag off the server fallback seeds preferences again, so the flag really gates the boundary', () => {
  const off = { 'htpr-9961-display-type-boundary': false };
  const board = observe(boardDocument(defaultBoardDisplay(985), off));
  assert.equal(board.boardLayoutPreferenceAtom, 'board');
  assert.deepEqual(board.tableVisibleColumnsAtom, DEFAULT_TABLE_COLUMNS);
  assert.equal(board.showQuickTipsAtom, true);
  assert.deepEqual(board.user, { id: 985 });
  const inbox = observe(inboxDocument(defaultBoardDisplay(985), off));
  assert.equal(inbox.showQuickTipsAtom, true);
  assert.deepEqual(inbox.user, { id: 985 });
});

test('a saved display cookie still seeds the board and inbox preferences on a cold render', () => {
  const saved = parseBoardDisplay(JSON.stringify(COOKIE), 985);
  const board = observe(boardDocument(saved, GATED));
  assert.equal(board.boardLayoutPreferenceAtom, 'board');
  assert.equal(board.appShellRailAtom, false);
  assert.equal(board.appShellRailExpandedAtom, true);
  assert.equal(board.showEmptyViewTabsAtom, false);
  assert.deepEqual(board.tableVisibleColumnsAtom, DEFAULT_TABLE_COLUMNS);
  assert.equal(board.keepAiChatClosedAtom, true);
  const inbox = observe(inboxDocument(saved, GATED));
  assert.equal(inbox.appShellRailAtom, false);
  assert.equal(inbox.appShellRailExpandedAtom, true);
  assert.equal(inbox.showQuickTipsAtom, true);
  assert.equal(inbox.keepAiChatClosedAtom, true);
  assert.equal(inbox.openAiChatByDefaultAtom, false);
});

test('cookies and server fallbacks carry distinct display sources so the boundary is reachable only from a cookie', () => {
  assert.equal(parseBoardDisplay(JSON.stringify(COOKIE), 985).displaySource, 'cookie');
  assert.equal(isSavedCookieDisplay(parseBoardDisplay(JSON.stringify(COOKIE), 985)), true);
  assert.equal(defaultBoardDisplay(985).displaySource, 'server-default');
  assert.equal(isSavedCookieDisplay(defaultBoardDisplay(985)), false);
  assert.equal(parseBoardDisplay(JSON.stringify({ ...COOKIE, accountId: 986 }), 985), null);
  assert.equal(parseBoardDisplay(undefined, 985), null);
});
