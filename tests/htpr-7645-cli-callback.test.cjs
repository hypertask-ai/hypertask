const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const React = require('react');
const { JSDOM } = require('jsdom');
const ts = require('typescript');

const file = path.resolve(__dirname, '../src/app/cli-auth/page.tsx');
const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.React,
    esModuleInterop: true,
  },
  fileName: file,
}).outputText;
const code = 'dummy code+&=?#/%';

async function withPage(query, check, { agentCodeSignIn = false, theme = 'light', paintedDark = false } = {}) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: 'https://app.hypertask.ai/cli-auth',
  });
  const previous = new Map(
    ['window', 'document', 'navigator', 'MutationObserver', 'IS_REACT_ACT_ENVIRONMENT'].map((key) => [
      key, Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  const minted = [];
  const navigated = [];
  const errors = [];
  let root;
  try {
    for (const [key, value] of Object.entries({
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      MutationObserver: dom.window.MutationObserver,
      IS_REACT_ACT_ENVIRONMENT: true,
    })) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    if (paintedDark) dom.window.document.documentElement.classList.add('dark');
    const mocks = {
      react: React,
      'next/navigation': {
        useSearchParams: () => new URLSearchParams(query),
        useRouter: () => ({ push: (url) => navigated.push(url) }),
      },
      'next/image': { __esModule: true, default: (props) => React.createElement('img', props) },
      '@/hooks/General/useCurrentUserCheckFromCookies': {
        __esModule: true, default: () => ({ id: 42, email: 'fixture@example.test' }),
      },
      axios: { __esModule: true, default: {
        post: async (url) => { minted.push(url); return { data: { code } }; },
      } },
      'react-hot-toast': { toast: { success() {}, error: (message) => errors.push(message) } },
      '@/utils/undoActions/helperFuncs': { cn: (...values) => values.join(' ') },
      '@/assets/hypertaskLogoWhite.png': { __esModule: true, default: 'fixture.png' },
      '@/assets/HTC_without_text.png': { __esModule: true, default: 'dark-mark.png' },
      '@/hooks/MultiPages/HTC/useDarkMode': {
        __esModule: true, default: () => ({ effectiveTheme: theme }),
      },
      '@/lib/auth/safeReturnTo': {
        POST_CLI_NEXT_REDIRECT_KEY: 'fixture-next',
        parseSafePostCliRedirect: () => null,
        CLI_CALLBACK_WINDOW_NAME: 'fixture-callback',
      },
      'lucide-react': { Copy: () => React.createElement('svg') },
      'next/link': { __esModule: true, default: ({ children, ...props }) => React.createElement('a', props, children) },
      '@/hooks/useFlag': {
        useFlag: (key) => key === 'htpr-7552-agent-code-signin' && agentCodeSignIn,
        useFlagReady: () => true,
      },
      '@/components/Modals/OptionPicker': { __esModule: true, default: () => null },
      '@/lib/flags/definitions/htpr-9955-headless-agent-login': { HTPR_9955_HEADLESS_AGENT_LOGIN_FLAG: 'htpr-9955-headless-agent-login' },
      '@/lib/flags/keys': { HTPR_9869_AUTH_ACCESS_ERROR_HANDLER_FLAG: 'htpr-9869-auth-access-error-handler' },
      '@/lib/errors/userError': { notifyError: (_err, options) => errors.push(options?.fallback ?? '') },
      zod: require('zod'),
    };
    const mod = { exports: {} };
    const browser = { location: { set href(url) { navigated.push(url); } } };
    new Function('require', 'module', 'exports', 'React', 'window', 'localStorage', 'console', 'fetch', compiled)(
      (name) => {
        assert.ok(Object.hasOwn(mocks, name), `unexpected import: ${name}`);
        return mocks[name];
      },
      mod, mod.exports, React, browser, dom.window.localStorage, { error() {} },
      async (url) => {
        assert.equal(url, '/api/cli/device/start');
        return { ok: true, json: async () => ({
          id: '313a1ed0-d258-4086-9abd-41a122e44e3d',
          code: 'ABCD-1234',
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        }) };
      },
    );
    root = require('react-dom/client').createRoot(dom.window.document.getElementById('root'));
    await React.act(async () => root.render(React.createElement(mod.exports.default)));
    const container = dom.window.document.getElementById('root');
    const click = async (label) => {
      const button = [...container.querySelectorAll('button')].find((item) => item.textContent === label);
      assert.ok(button, `missing button: ${label}`);
      await React.act(async () => button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));
    };
    await check({ container, click, minted, navigated, errors });
  } finally {
    if (root) await React.act(async () => root.unmount());
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    dom.window.close();
  }
}

test('CLI authorize refuses malformed callback ports before minting', async () => {
  for (const port of [
    '3456@callback.example.test', '3456/callback', '3456?next=x', '3456#x',
    'abc', '3.5', '1e3', '0x50', ' 3456', '3456 ', '3456\n', '\t3456',
    '+3456', '-1', '0', '00000', '65536', '99999', '123456', '３４５６',
  ]) {
    await withPage(`port=${encodeURIComponent(port)}`, async ({ container, click, minted, navigated, errors }) => {
      await click('Allow and continue');
      assert.match(container.textContent, /Failed to generate authentication code/);
      assert.equal(container.querySelector('#cli-callback-url'), null);
      assert.equal(container.querySelector('#cli-auth-code'), null);
      assert.deepEqual(minted, [], port);
      assert.deepEqual(navigated, [], port);
      assert.equal(errors.length, 1);
    });
  }
});

test('CLI authorize keeps numeric callbacks on localhost', async () => {
  for (const [query, port] of [
    ['', 3456], ['port=', 3456], ['port=4567', 4567],
    ['port=1', 1], ['port=65535', 65535], ['port=00080', 80],
  ]) {
    await withPage(query, async ({ container, click, minted, navigated, errors }) => {
      assert.deepEqual(minted, []);
      await click('Allow and continue');
      assert.deepEqual(minted, ['/api/cli/generate-code']);
      assert.deepEqual(navigated, []);
      assert.deepEqual(errors, []);
      assert.equal(container.querySelector('#cli-auth-code').value, code);
      const callback = container.querySelector('#cli-callback-url').value;
      assert.equal(callback, `http://localhost:${port}/callback?code=${encodeURIComponent(code)}`);
      const url = new URL(callback);
      assert.equal(url.protocol, 'http:');
      assert.equal(url.hostname, 'localhost');
      assert.equal(url.username, '');
      assert.equal(url.password, '');
      assert.equal(url.pathname, '/callback');
      assert.deepEqual([...url.searchParams], [['code', code]]);
      assert.equal(url.hash, '');
      await click("I'm on the same device");
      assert.deepEqual(navigated, [callback]);
    });
  }
});

test('CLI consent cancellation does not mint or navigate', async () => {
  await withPage('port=4567', async ({ container, click, minted, navigated }) => {
    await click('Cancel');
    assert.match(container.textContent, /You chose not to connect the CLI/);
    assert.deepEqual(minted, []);
    assert.deepEqual(navigated, []);
  });
});

test('agent-page repair leaves legacy and flag-off sign-in unchanged', async () => {
  for (const [query, agentCodeSignIn] of [['agent=1', false], ['', true]]) {
    await withPage(query, async ({ container, click, minted }) => {
      assert.match(container.textContent, /Authenticating HyperTask CLI/);
      assert.doesNotMatch(container.textContent, /Get a five-minute code/);
      const mark = container.querySelector('img');
      assert.equal(mark.getAttribute('src'), 'fixture.png');
      assert.equal(mark.getAttribute('width'), '200');
      assert.equal(mark.getAttribute('height'), '28');
      assert.ok(mark.parentElement.parentElement.classList.contains('rounded'));
      await click('Allow and continue');
      assert.deepEqual(minted, ['/api/cli/generate-code']);
      assert.ok(container.querySelector('#cli-auth-code').classList.contains('rounded'));
    }, { agentCodeSignIn });
  }
});

test('flagged agent page uses the light mark when the page is already painted dark', async () => {
  await withPage('agent=1', async ({ container }) => {
    assert.equal(container.querySelector('img').getAttribute('src'), '/loginLogoMain.png');
  }, { agentCodeSignIn: true, theme: 'light', paintedDark: true });
});

test('flagged agent page uses theme marks and 4px cards, fields, buttons and links', async () => {
  for (const [theme, src] of [['light', 'dark-mark.png'], ['dark', '/loginLogoMain.png']]) {
    await withPage('agent=1', async ({ container, click, minted }) => {
      assert.match(container.textContent, /Sign in an agent/);
      const mark = container.querySelector('img');
      assert.equal(mark.getAttribute('src'), src);
      assert.equal(mark.getAttribute('width'), '47');
      assert.equal(mark.getAttribute('height'), '59');
      assert.ok(mark.parentElement.parentElement.classList.contains('rounded-[4px]'));
      await click('Get a five-minute code');
      assert.equal(container.querySelector('#agent-login-command').value, 'hypertask login --code ABCD-1234');
      for (const element of container.querySelectorAll('button, input, a')) {
        assert.ok(element.classList.contains('rounded-[4px]'), element.outerHTML);
      }
      assert.deepEqual(minted, []);
    }, { agentCodeSignIn: true, theme });
  }
});
