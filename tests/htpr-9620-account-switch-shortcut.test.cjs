const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");

const shortcut = load("src/lib/keyboard/accountSwitchShortcut.ts");

const ACCOUNTS = [
  { id: 1, sessionToken: "token-1" },
  { id: 2, sessionToken: "token-2" },
  { id: 3, sessionToken: "token-3" },
];

function keyEvent(overrides = {}) {
  const calls = [];
  return {
    calls,
    altKey: false,
    code: "Digit2",
    ctrlKey: true,
    metaKey: false,
    shiftKey: true,
    repeat: false,
    target: { tagName: "DIV", isContentEditable: false, closest: () => null },
    preventDefault: () => calls.push("preventDefault"),
    stopImmediatePropagation: () => calls.push("stopImmediatePropagation"),
    ...overrides,
  };
}

function run(event, { enabled = true, accounts = ACCOUNTS, activeId = 1 } = {}) {
  const switched = [];
  const result = shortcut.runAccountSwitchShortcut({
    event,
    enabled,
    accounts,
    activeId,
    switchAccount: async (sessionToken) => {
      switched.push(sessionToken);
      return true;
    },
  });
  return { result, switched };
}

test("Ctrl+Shift+Digit1..Digit9 map to account indexes 0..8", () => {
  for (let digit = 1; digit <= 9; digit += 1) {
    assert.equal(shortcut.accountSwitchIndex(keyEvent({ code: `Digit${digit}` })), digit - 1);
  }
  assert.equal(shortcut.accountSwitchIndex(keyEvent({ code: "Digit0" })), null);
  assert.equal(shortcut.accountSwitchIndex(keyEvent({ code: "Numpad2" })), null);
  assert.equal(shortcut.accountSwitchIndex(keyEvent({ code: "KeyA" })), null);
  assert.equal(shortcut.accountSwitchShortcutLabel(0), "Ctrl+Shift+1");
  assert.equal(shortcut.accountSwitchShortcutLabel(8), "Ctrl+Shift+9");
});

test("ignores the press unless exactly Ctrl and Shift are held", () => {
  for (const modifiers of [
    { altKey: true },
    { metaKey: true },
    { shiftKey: false },
    { ctrlKey: false },
    { ctrlKey: false, metaKey: true },
    { repeat: true },
  ]) {
    const event = keyEvent(modifiers);
    const { result, switched } = run(event);
    assert.equal(result, null, JSON.stringify(modifiers));
    assert.deepEqual(switched, []);
    assert.deepEqual(event.calls, []);
  }
});

test("ignores an index past the signed-in accounts", () => {
  const event = keyEvent({ code: "Digit4" });
  const { result, switched } = run(event);
  assert.equal(result, null);
  assert.deepEqual(switched, []);
  assert.deepEqual(event.calls, []);
});

test("ignores the account that is already active", () => {
  const event = keyEvent({ code: "Digit1" });
  assert.equal(run(event, { activeId: 1 }).result, null);
  assert.deepEqual(event.calls, []);

  const merged = [{ id: 9, sessionToken: "" }, ...ACCOUNTS];
  assert.equal(run(keyEvent({ code: "Digit1" }), { accounts: merged, activeId: null }).result, null);
});

test("ignores the press while typing in an input, textarea, select or editor", () => {
  const targets = [
    { tagName: "INPUT", closest: () => null },
    { tagName: "TEXTAREA", closest: () => null },
    { tagName: "SELECT", closest: () => null },
    { tagName: "DIV", isContentEditable: true, closest: () => null },
    { tagName: "P", isContentEditable: false, closest: (selector) => (selector.includes(".ProseMirror") ? {} : null) },
  ];
  for (const target of targets) {
    const event = keyEvent({ target });
    const { result, switched } = run(event);
    assert.equal(result, null, target.tagName);
    assert.deepEqual(switched, []);
    assert.deepEqual(event.calls, []);
  }
});

test("does nothing when the flag is off", () => {
  const event = keyEvent();
  const { result, switched } = run(event, { enabled: false });
  assert.equal(result, null);
  assert.deepEqual(switched, []);
  assert.deepEqual(event.calls, []);
});

test("switches to the Nth account through switchAccount with its session token", async () => {
  const assigned = [];
  const activated = [];
  const previousWindow = global.window;
  global.window = { location: { assign: (value) => assigned.push(value) } };
  try {
    const accounts = load("src/lib/auth/accounts.ts", {
      nookies: { __esModule: true, default: {}, parseCookies: () => ({}) },
      "@/lib/configs/auth.config": { default: { cookies: { user: "nookies_user" } } },
      "@/lib/auth/betterAuthClient": {
        authClient: {
          multiSession: {
            setActive: async ({ sessionToken }) => {
              activated.push(sessionToken);
              return {};
            },
          },
        },
      },
    });
    const event = keyEvent({ code: "Digit3" });
    const switching = shortcut.runAccountSwitchShortcut({
      event,
      enabled: true,
      accounts: ACCOUNTS,
      activeId: 1,
      switchAccount: accounts.switchAccount,
    });
    assert.deepEqual(event.calls, ["preventDefault", "stopImmediatePropagation"]);
    assert.equal(await switching, true);
    assert.deepEqual(activated, ["token-3"]);
    assert.deepEqual(assigned, ["/inbox"]);
  } finally {
    global.window = previousWindow;
  }
});

function renderShortcutHook(enabled) {
  const listed = [];
  const listeners = [];
  const cleanups = [];
  const previousWindow = global.window;
  global.window = {
    addEventListener: (type, handler, capture) => listeners.push({ type, handler, capture }),
    removeEventListener: () => {},
  };
  try {
    const { useAccountSwitchShortcut } = load("src/hooks/General/useAccountSwitchShortcut.ts", {
      react: {
        useState: (initial) => [initial, () => {}],
        useEffect: (effect) => {
          const cleanup = effect();
          if (cleanup) cleanups.push(cleanup);
        },
      },
      "@/lib/auth/accounts": {
        getActiveAccountId: () => 1,
        listAccounts: async () => {
          listed.push(true);
          return [];
        },
        mergeCurrentAccount: (list) => list,
        switchAccount: async () => true,
      },
      "@/lib/keyboard/accountSwitchShortcut": shortcut,
    });
    useAccountSwitchShortcut(enabled);
    cleanups.forEach((cleanup) => cleanup());
  } finally {
    global.window = previousWindow;
  }
  return { listed, listeners };
}

test("the global hook lists accounts and listens for keydown only while enabled", () => {
  const off = renderShortcutHook(false);
  assert.deepEqual(off.listed, []);
  assert.deepEqual(off.listeners, []);

  const on = renderShortcutHook(true);
  assert.equal(on.listed.length, 1);
  assert.deepEqual(on.listeners.map(({ type, capture }) => ({ type, capture })), [{ type: "keydown", capture: true }]);
});

test("the global providers mount the hook behind the flag for signed-in users", () => {
  const source = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../src/components/ProviderGlobal/GloablProviders.tsx"),
    "utf8",
  );
  assert.match(source, /useAccountSwitchShortcut\(accountSwitchShortcut && authenticatedUserId !== null\)/);
});
