const test = require('node:test');
const assert = require('node:assert/strict');
const { loadModule } = require('./helpers/loadModule.cjs');
const React = require('react');
const { JSDOM } = require('jsdom');

const BASE_MOCKS = {
  'next/navigation': {
    useSearchParams: () => new URLSearchParams(),
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  },
  'next/image': { default: ({ priority, fill, ...rest }) => React.createElement('img', rest) },
  '@/utils/undoActions/helperFuncs': { cn: (...parts) => parts.filter(Boolean).join(' ') },
  '@/utils/emailClients': { openGmail() {}, openOutlook() {} },
};

async function mount(file, mocks, props, check, exportName = 'default') {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://app.hypertask.ai' });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let root;
  try {
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const Component = loadModule(file, { ...BASE_MOCKS, ...mocks })[exportName];
    root = require('react-dom/client').createRoot(dom.window.document.getElementById('root'));
    await React.act(async () => root.render(React.createElement(Component, props)));
    await check({ container: dom.window.document.getElementById('root'), dom });
  } finally {
    if (root) await React.act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

const DARK_SURFACE = /bg-gradient-dark|bg-\[#0a0012\]|text-gray-400|text-blue-400|text-red-400|text-white\/\d|bg-white\/\d|text-white(?![\w-])/;

test('verify email invite offers free-account copy on theme tokens', async () => {
  await mount(
    'src/components/EmailVerification/EmailVerificationContent.tsx',
    {},
    { email: 'qa@example.test', isResending: false, errorMessage: '', onResend() {} },
    ({ container }) => {
      const html = container.innerHTML;
      assert.match(container.textContent, /free account/);
      assert.doesNotMatch(container.textContent, /free trial/i);
      assert.match(container.textContent, /Confirmation email sent to/);
      assert.match(html, /bg-cardBackground/);
      assert.match(html, /text-white-black/);
      assert.doesNotMatch(html, DARK_SURFACE);
    },
    'EmailVerificationContent',
  );
});

test('verify email page paints the page token instead of the fixed dark gradient', async () => {
  await mount(
    'src/app/verify-email/page.tsx',
    {
      '@/hooks/useFlag': { useFlag: () => true },
      '@/hooks/useResendVerificationEmail': { useResendVerificationEmail: () => ({ isResending: false, errorMessage: '', handleResend() {} }) },
      '@/hooks/useEmailVerificationStatus': { useEmailVerificationStatus: () => ({ status: 'pending', errorMessage: '', verifyWithToken() {} }) },
      '@/hooks/General/useCurrentUserCheckFromCookies': { default: () => null },
    },
    {},
    ({ container }) => {
      const wrapper = container.firstElementChild;
      assert.equal(wrapper.classList.contains('bg-pageBackground'), true);
      assert.doesNotMatch(container.innerHTML, DARK_SURFACE);
      assert.match(container.textContent, /Verify Your Email/);
    },
  );
});

test('blocking verification modal drops the dark gradient and offers a sign-out exit', async () => {
  const signOuts = [];
  await mount(
    'src/components/Modals/EmailVerificationModal/index.tsx',
    {
      '@/components/Common/CommonModalComponents': { ModalContainerCustom: ({ children, className }) => React.createElement('div', { className }, children) },
      reactstrap: { ModalHeader: ({ children }) => React.createElement('div', null, children) },
      '@/lib/state': { useRecoilValue: () => ({ id: 985, email: 'qa@example.test' }) },
      '@/store': { currentUserAtom: {} },
      '@/hooks/useResendVerificationEmail': { useResendVerificationEmail: () => ({ isResending: false, errorMessage: '', handleResend() {} }) },
      '@/hooks/useEmailVerificationStatus': { useEmailVerificationStatus: () => ({ status: 'pending' }) },
      '@/hooks/MultiPages/HTC/useSignout': {
        useSignout: () => ({
          handleHardReset: async () => {
            signOuts.push(true);
            return true;
          },
        }),
      },
    },
    { currentUser: null, onVerified() {} },
    async ({ container, dom }) => {
      assert.match(container.innerHTML, /bg-modalBackground/);
      assert.doesNotMatch(container.innerHTML, /bg-gradient-dark|bg-black/);
      const exit = [...container.querySelectorAll('button')].find((button) => /Sign out and use a different email/.test(button.textContent));
      assert.ok(exit, 'the blocking modal must offer a way out');
      await React.act(async () => {
        exit.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
      });
      assert.deepEqual(signOuts, [true]);
    },
  );
});

test('minimal login and oauth redirect views use theme surfaces and error tokens', async () => {
  await mount(
    'src/app/login/Login-2-AB-test/index.tsx',
    {
      'next/navigation': { useSearchParams: () => new URLSearchParams('authError=google_signup_disabled'), useRouter: () => ({ push() {}, replace() {} }) },
      '../LoginButton': { default: () => null },
      '../EmailAuth': { default: () => null },
      '@/components/analytics/StoreUTM': { default: () => null },
    },
    {},
    ({ container }) => {
      assert.match(container.innerHTML, /bg-pageBackground/);
      assert.match(container.innerHTML, /text-destructive/);
      assert.doesNotMatch(container.innerHTML, DARK_SURFACE);
      assert.match(container.textContent, /Google sign-in didn/);
    },
  );

  await mount(
    'src/app/oauth/login/page.tsx',
    { '@/components/LoadingSpinners/LoadingSpinner1': { default: () => null } },
    {},
    ({ container }) => {
      assert.match(container.innerHTML, /bg-pageBackground/);
      assert.doesNotMatch(container.innerHTML, DARK_SURFACE);
    },
  );

  await mount(
    'src/app/oauth/success/OAuthSuccessClient.tsx',
    {},
    { redirectUri: null, oauthCode: null },
    ({ container }) => {
      assert.match(container.innerHTML, /bg-pageBackground/);
      assert.match(container.innerHTML, /invert/);
      assert.doesNotMatch(container.innerHTML, DARK_SURFACE);
    },
  );
});
