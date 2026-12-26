const assert = require('node:assert/strict');
const test = require('node:test');
require('tsx/cjs');
const { loadModule } = require('./helpers/loadModule.cjs');

const keys = require("./helpers/flag-files.cjs").load("src/lib/flags/keys.ts");
const user = { id: 2343, displayName: 'Disposable QA', UserSetting: { notification: true } };

async function warming({ mobile, pathname, saveData = false }) {
  let shellLoads = 0;
  const effects = [], frames = [], idle = [], timers = [], listeners = new Map(), historyListeners = new Map(), imports = [], navigationEvents = [];
  const previousWindow = global.window, previousDocument = global.document;
  global.window = { innerWidth: mobile ? 390 : 1440, location: { pathname }, history: { state: {} }, navigator: { connection: { saveData, effectiveType: '4g' } },
    addEventListener: (name, fn) => historyListeners.set(name, fn), removeEventListener: name => historyListeners.delete(name),
    Event: global.Event, dispatchEvent: event => navigationEvents.push(event),
    requestAnimationFrame: fn => { frames.push(fn); return frames.length; }, cancelAnimationFrame: () => {},
    requestIdleCallback: fn => { idle.push(fn); return idle.length; }, cancelIdleCallback: () => {},
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout: () => {},
  };
  global.document = { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name) };
  const mocks = {
    react: { useEffect: fn => effects.push(fn), useRef: value => ({ current: value }), useState: value => [typeof value === 'function' ? value() : value, () => {}],
      useSyncExternalStore: () => pathname },
    'react-dom': {}, 'react/jsx-runtime': {},
    'next/navigation': { usePathname: () => pathname, useRouter: () => ({}) },
    '@tanstack/react-query': { useQueryClient: () => ({}) },
    '@/lib/state': { useRecoilValue: () => user }, '@/store': {},
    '@/hooks/useFlag': { useFlag: () => false },
    '@/lib/flags/keys': keys,
    '@/lib/navigation/cachedTaskDetail': { cachedTaskDetailLocation: () => undefined },
    '@/hooks/Task Detail/useTicketShell': { loadTicketShell: async () => { shellLoads++; }, useTicketHydrated: () => false, useTicketShell: () => undefined },
    '@/lib/analytics/productPerformance': { PRODUCT_PERFORMANCE_READY_EVENT: 'hypertask:product-performance-ready' },
    '@/utils/helperFunctions/helperFunctions': {}, '@/lib/constants/constants': {},
  };
  for (const name of [
    '@/components/Modals/SwipeUnread/EmbeddedTaskDetail',
    '@/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/TopRow/DescriptionEmojiButton',
    '@/components/PageComponents/TaskDetail/CommentAndDescription/DescriptionContainer/BottomRow/DescriptionReactions',
    '@/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/CommentReactions',
    '@/components/PageComponents/TaskDetail/CommentAndDescription/CommentContainer/EmojiOptionsComp',
    '@/lib/constants/emojiData', '@/firebase', 'firebase/messaging', '@/components/RTE/Extensions/lazyEmojiData',
  ]) {
    Object.defineProperty(mocks, name, { get: () => { imports.push(name); return { default: () => null, ensureEmojiData: async () => {} }; } });
  }
  const cleanups = [];
  try {
    const Component = loadModule('src/components/PageComponents/TaskDetail/CachedTaskDetailNavigation.tsx', mocks).default;
    const children = { realContent: true };
    assert.equal(Component({ children, accountId: user.id }), children, 'warming never hides or replaces real content');
    for (const effect of effects) { const cleanup = effect(); if (cleanup) cleanups.push(cleanup); }
    assert.equal(navigationEvents.length, 1, 'route commits publish a location notification regardless of other flags');
    assert.ok(navigationEvents[0] instanceof window.Event);
    assert.equal(navigationEvents[0].type, 'cached-task-detail-navigation');
    while (frames.length) frames.shift()();
    while (idle.length) idle.shift()();
    while (timers.length) timers.shift()();
    await Promise.resolve(); await Promise.resolve();
    historyListeners.get('hypertask:product-performance-ready')();
    while (idle.length) idle.shift()();
    while (timers.length) timers.shift()();
    await Promise.resolve(); await Promise.resolve();
    const automatic = [...imports];
    const automaticShellLoads = shellLoads;
    assert.equal(typeof historyListeners.get('cached-task-detail-popstate'), 'function', 'authorized navigation always registers history recovery');
    assert.equal(typeof listeners.get('pointerdown'), 'function');
    listeners.get('pointerdown')({ type: 'pointerdown' });
    listeners.get('pointerdown')({ type: 'pointerdown' });
    await Promise.resolve(); await Promise.resolve();
    return { automatic, automaticShellLoads, afterIntent: imports };
  } finally {
    cleanups.reverse().forEach(fn => fn());
    assert.equal(listeners.has('pointerdown'), false, 'unmount removes the warming listener');
    assert.equal(historyListeners.has('cached-task-detail-popstate'), false, 'unmount removes history recovery');
    global.window = previousWindow; global.document = previousDocument;
  }
}

const ticketView = '@/components/Modals/SwipeUnread/EmbeddedTaskDetail';
for (const pathname of ['/project', '/inbox', '/my-tasks']) {
  for (const connection of [{ mobile: true }, { mobile: false }, { mobile: false, saveData: true }]) {
    test(`${pathname} ${JSON.stringify(connection)}: the full ticket view waits for a press and loads once`, async () => {
      const result = await warming({ pathname, ...connection });
      assert.equal(result.automaticShellLoads, 1, 'the light ticket shell loads once the page is ready');
      assert.deepEqual(result.automatic, [], 'the page being ready loads no optional feature');
      assert.deepEqual(result.afterIntent, [ticketView], 'a press loads only the ticket view');
    });
  }
}
