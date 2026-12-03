const assert = require('node:assert/strict');
const test = require('node:test');
const { loadModule } = require('./helpers/loadModule.cjs');
const { definitions } = require('./helpers/flag-files.cjs');

const keys = {
  phoneZoom: 'htpr-8145-phone-zoom',
  ticketShellEnabled: 'htpr-7627-ticket-first-screen',
  chipEventsFlag: 'htpr-7978-ai-chip-events',
  cutStartupScripts: 'htpr-9936-cut-startup-scripts',
  sidebarFirstPaint: 'htpr-7615-sidebar-first-paint',
  keepAiChatClosed: 'htpr-7530-keep-ai-chat-closed',
  manualChat: 'htpr-8088-manual-chat',
  autoOpenSwitches: 'htpr-7650-ai-chat-open-switches',
  roundedEnabled: 'htpr-7328-rounded-theme',
  graphite2Enabled: 'htpr-8054-graphite-2',
  flagReaderSubscribe: 'htpr-7560-flag-reader-subscribe',
  firstVisitFlagSeedFlag: 'htpr-7718-first-visit-flag-seed',
};

function fixture() {
  let rows = [];
  let email;
  const calls = [];
  const flags = loadModule('src/lib/flags.ts', {
    '@/lib/prisma': {
      featureFlag: {
        findUnique: async ({ where }) => rows.find(row => row.key === where.key) ?? null,
        findMany: async () => rows,
      },
      user: { findUnique: async () => ({ email }) },
    },
    react: { cache: fn => fn },
    '@/lib/flags/modeCache': {
      flagModeScope: { getStore: () => undefined },
      readProcessFlagCache: () => rows,
    },
  });
  const { readThemeVisibility } = loadModule('src/lib/themeVisibilityServer.ts', { '@/lib/flags': flags });
  const { resolveLayoutFlags } = loadModule('src/lib/firstScreen/layoutFlags.ts', {
    'server-only': {},
    '@/lib/flags': { ...flags, featureFlagsForUser: async id => {
      calls.push(id);
      return flags.featureFlagsForUser(id);
    } },
  });
  return {
    flags, resolveLayoutFlags, calls,
    set(mode, nextEmail) {
      rows = mode ? definitions().map(({ key }, index) => ({ key, mode: mode === 'mixed' ? ['EVERYONE', 'OFF', 'OWNER_ONLY', 'OWNER_AND_QA'][index % 4] : mode })) : [];
      email = nextEmail;
      calls.length = 0;
    },
    async serial(userId, isMobile) {
      const result = {};
      for (const [name, key] of Object.entries(keys)) result[name] = await flags.isFeatureEnabled(key, userId ?? -1);
      result.phoneZoom = isMobile && result.phoneZoom;
      result.sidebarFirstPaint = userId !== null && result.sidebarFirstPaint;
      for (const name of ['keepAiChatClosed', 'manualChat', 'autoOpenSwitches']) result[name] = result.sidebarFirstPaint && result[name];
      result.firstVisitFlagSeedFlag = userId !== null && result.firstVisitFlagSeedFlag;
      result.visibility = await readThemeVisibility(userId ?? -1);
      return result;
    },
  };
}

const identities = [[6, 'valentin.yeo@gmail.com'], [985, 'valentin@hypertask.ai'], [42, 'other@example.com'], [null, ''], [6, 'other@example.com']];

test('batched flags match serial lookups for every audience, mode, device and server seed', async () => {
  const f = fixture();
  for (const mode of ['EVERYONE', 'OFF', 'OWNER_ONLY', 'OWNER_AND_QA', 'mixed', null]) {
    for (const [userId, email] of identities) {
      f.set(mode, email);
      const values = await f.flags.featureFlagsForUser(userId ?? -1);
      const seed = { flags: { accountId: userId ?? -1, evaluatedAt: new Date().toISOString(), values } };
      for (const isMobile of [false, true]) {
        const expected = await f.serial(userId, isMobile);
        f.calls.length = 0;
        assert.deepEqual(await f.resolveLayoutFlags(userId, isMobile), expected);
        assert.deepEqual(f.calls, [userId ?? -1]);
        for (const candidates of [[seed, null, null], [null, seed, null], [null, null, seed]]) {
          f.calls.length = 0;
          assert.deepEqual(await f.resolveLayoutFlags(userId, isMobile, candidates), expected);
          assert.deepEqual(f.calls, []);
        }
      }
    }
  }
});

test('wrong-account and incomplete seeds fall back to one batch, or the next complete candidate', async () => {
  const f = fixture();
  f.set('EVERYONE', 'valentin@hypertask.ai');
  const values = await f.flags.featureFlagsForUser(985);
  const complete = { flags: { accountId: 985, values } };
  const wrong = { flags: { accountId: 6, values } };
  const partial = { flags: { accountId: 985, values: { ...values, [keys.manualChat]: undefined } } };
  const expected = await f.serial(985, true);
  assert.deepEqual(await f.resolveLayoutFlags(985, true, [wrong, partial]), expected);
  assert.deepEqual(f.calls, [985]);
  f.calls.length = 0;
  assert.deepEqual(await f.resolveLayoutFlags(985, true, [wrong, partial, complete]), expected);
  assert.deepEqual(f.calls, []);
});

test('sidebar and theme children stay disabled when their parent switches are off', async () => {
  const f = fixture();
  f.set('EVERYONE', 'valentin@hypertask.ai');
  const values = await f.flags.featureFlagsForUser(985);
  values[keys.sidebarFirstPaint] = false;
  values['htpr-8710-restore-themes'] = false;
  const result = await f.resolveLayoutFlags(985, true, [{ flags: { accountId: 985, values } }]);
  assert.equal(result.keepAiChatClosed, false);
  assert.equal(result.manualChat, false);
  assert.equal(result.autoOpenSwitches, false);
  assert.deepEqual(result.visibility, { restore: false, loaded: true, system: false, porcelain: false, graphite: false, amoled: false, dia: false });
});

test('RootLayout batches behind its flag and keeps serial lookups when the flag is off', async () => {
  for (const batch of [true, false]) for (const scenario of ['shell', 'board', 'inbox', 'first-visit', 'rsc', 'anonymous', 'shell-off', 'seed-off']) {
    const label = `${scenario} batch ${batch}`;
    const shell = { flags: { accountId: 985, values: {} } };
    const document = { flags: shell.flags, display: { isMobile: false } };
    let shellReads = 0;
    let seedReads = 0;
    const Provider = () => null;
    const noop = () => null;
    const { default: RootLayout } = loadModule('src/app/layout.tsx', {
      '@/styles/globals.scss': {}, '@/styles/tailwindThemes/rounded.css': {}, '@/styles/tailwindThemes/graphite-2.css': {}, '../../tokens.css': {},
      'next/headers': { cookies: async () => ({ get: () => undefined }), headers: async () => new Headers({ rsc: scenario === 'rsc' ? '1' : '0' }) },
      'next/script': noop,
      '@/utils/Providers': { default: Provider },
      '@/lib/configs/general.config': { DIV_ID_CONSTANTS: { bodyLayout: 'body-layout' } },
      '@/hooks/useFlag': { FeatureFlagProvider: noop, SubscribedFeatureFlagProvider: noop },
      '@/components/Analytics/PostHogAnalytics': { default: noop },
      '@vercel/speed-insights/next': { SpeedInsights: noop },
      '@/components/ErrorBoundary/ClientErrorReporter': { default: noop },
      '@/lib/ai/AiChipEventRecorder': { AiChipEventRecorder: noop },
      '@/components/System/DeploySkewGuard': { default: noop },
      '@/components/FilesImageFallback': { default: noop },
      '@/utils/serverActions': { isMobileDevice: async () => ({ isMobile: true, isApple: false }) },
      '@/lib/fonts/inter': { inter: {} }, '@/lib/fonts/newsreader': { newsreader: {} }, '@/lib/fonts/ibmPlexSans': { ibmPlexSans: {} },
      '@/lib/auth/session': { verifySession: () => scenario === 'anonymous' ? null : { id: 985 } },
      '@/lib/flags': { isFeatureEnabled: async (key, id) => {
        assert.equal(id, scenario === 'anonymous' ? -1 : 985);
        if (key === 'htpr-9919-batch-layout-flags') return batch;
        assert.equal(batch, false, `unexpected serial lookup ${key}`);
        return key === keys.ticketShellEnabled ? scenario !== 'shell-off' : key === keys.firstVisitFlagSeedFlag && scenario !== 'seed-off';
      } },
      '@/lib/themeVisibilityServer': { readThemeVisibility: async () => ({ loaded: true, restore: false }) },
      '@/lib/firstScreen/serverBoardDocument': { getServerBoardDocument: async () => scenario === 'board' ? document : null },
      '@/lib/firstScreen/serverInboxDocument': { getServerInboxDocument: async () => scenario === 'inbox' ? document : null },
      '@/lib/firstScreen/serverTicketShell': { getServerTicketShell: async () => { shellReads++; return ['shell', 'shell-off'].includes(scenario) ? shell : null; } },
      '@/lib/firstScreen/serverFlags': { getFirstVisitFlagSeed: async id => { seedReads++; assert.equal(id, 985); return shell.flags; } },
      '@/lib/firstScreen/layoutFlags': { resolveLayoutFlags: async (id, mobile, candidates) => {
        assert.equal(batch, true, label);
        assert.equal(id, scenario === 'anonymous' ? null : 985);
        assert.equal(mobile, true);
        assert.equal(candidates[2], ['shell', 'shell-off'].includes(scenario) ? shell : null);
        return { ticketShellEnabled: scenario !== 'shell-off', firstVisitFlagSeedFlag: scenario !== 'seed-off', visibility: { loaded: true, restore: false } };
      } },
    });
    const html = await RootLayout({ children: null });
    const provider = html.props.children[1].props.children.find(node => node?.type === Provider);
    assert.equal(shellReads, batch || scenario === 'shell-off' ? 1 : 2, label);
    assert.equal(provider.props.shellSeed, scenario === 'shell' ? shell : null, label);
    assert.equal(provider.props.firstScreen, ['board', 'inbox'].includes(scenario) ? document : null, label);
    const shouldSeed = ['first-visit', 'shell-off'].includes(scenario);
    assert.equal(seedReads, shouldSeed ? 1 : 0, label);
    assert.equal(provider.props.flagSeed, shouldSeed ? shell.flags : null, label);
  }
});
