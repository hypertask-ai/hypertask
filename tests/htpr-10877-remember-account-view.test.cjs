const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

const FLAG = "htpr-10877-remember-account-view";
const KEY = "ht-account-last-route";
const A = { id: 1, sessionToken: "t1", name: "Ada", email: "ada@example.com", image: null };
const B = { id: 2, sessionToken: "t2", name: "Ben", email: "ben@example.com", image: null };
const BOARD = "/project?id=15&view=table&filter=a%20b#task-9";
const noop = () => {};
const passThrough = (props) => React.createElement(React.Fragment, null, props.children);

function browser(t, { enabled = true, rejectSwitch = false } = {}) {
  const view = mount();
  t.after(() => view.close());
  Object.assign(window.HTMLElement.prototype, { attachEvent: noop, detachEvent: noop, scrollIntoView: noop });
  const { localStorage } = window;
  const page = { activeId: 1, landed: [], reloads: 0, revoked: [], url: new URL("https://app.hypertask.ai/inbox") };
  const location = {
    get pathname() { return page.url.pathname; },
    get search() { return page.url.search; },
    get hash() { return page.url.hash; },
    assign: (to) => { page.landed.push(to); page.url = new URL(to, page.url); },
    reload: () => { page.reloads += 1; },
  };
  global.window = new Proxy(window, {
    get: (target, name) => {
      if (name === "location") return location;
      const value = Reflect.get(target, name, target);
      return typeof value === "function" && !/^[A-Z]/.test(String(name)) ? value.bind(target) : value;
    },
  });
  const accounts = [A, B];
  const multiSession = {
    listDeviceSessions: async () => ({ data: accounts.map((a) => ({ session: { token: a.sessionToken }, user: a })) }),
    setActive: async ({ sessionToken }) => {
      if (rejectSwitch) return { error: true };
      page.activeId = accounts.find((a) => a.sessionToken === sessionToken).id;
      return {};
    },
    revoke: async ({ sessionToken }) => { page.revoked.push(sessionToken); return { data: { status: true } }; },
  };
  const authClient = { multiSession, useListPasskeys: () => ({ data: [], isPending: false, refetch: noop }) };
  const loadUi = loader({
    reactstrap: { Modal: passThrough, ModalBody: passThrough, ModalHeader: passThrough, ModalFooter: passThrough },
    "@/hooks/useFlag": { useFlag: (key) => key === FLAG && enabled },
    "@/hooks/MultiPages/useClickOutside": { default: noop },
    "@/hooks/MultiPages/HTC/useSignout": { useSignout: () => ({}) },
    "@/components/Modals/SignOut/SignOutModal": { default: () => null },
    "next/navigation": { useSearchParams: () => new URLSearchParams() },
    "@/lib/state": { useSetRecoilState: () => noop },
    "@/store": { showCommandsAtom: {} },
    "@/components/Modals/Settings/settingsNavigation": { useSettingsNavigation: () => ({}) },
    "@/lib/auth/betterAuthClient": { authClient },
    "@/lib/clientCookies": { parseClientCookies: () => ({ nookies_user: JSON.stringify({ id: page.activeId }) }) },
    "@/lib/configs/auth.config": { default: { cookies: { user: "nookies_user", options: { path: "/" } } } },
  });
  const Modal = loadUi("src/components/Modals/commands/SwitchAccount/SwitchAccountModal.tsx").default;
  const { useAccountSwitchShortcut } = loadUi("src/hooks/General/useAccountSwitchShortcut.ts");
  const Shortcut = () => { useAccountSwitchShortcut(true); return null; };
  const show = async (Component) => {
    view.render(React.createElement(Component, { key: Math.random(), closeHandler: noop }));
    await React.act(async () => {});
  };
  const press = (init) => React.act(async () => document.body.dispatchEvent(
    new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })));
  return {
    page, view, loadUi, show, localStorage,
    visit: (to) => { page.url = new URL(to, page.url); },
    here: () => location.pathname + location.search + location.hash,
    saved: () => JSON.parse(localStorage.getItem(KEY) ?? "{}"),
    click: async (account) => {
      await show(Modal);
      const button = [...view.container.querySelectorAll("[data-common-modal-row]")].find((el) => el.textContent.includes(account.email));
      await React.act(async () => button.click());
    },
    digit: async (account) => { await show(Modal); await press({ key: String(account.id) }); },
    shortcut: async (account) => { await show(Shortcut); await press({ code: `Digit${account.id}`, ctrlKey: true, shiftKey: true }); },
  };
}

for (const way of ["click", "digit", "shortcut"]) {
  test(`${way}: each account returns to its own last page, and a first visit opens the Inbox`, async (t) => {
    const app = browser(t);
    app.visit(BOARD);
    await app[way](B);
    assert.equal(app.here(), "/inbox");
    app.visit("/detail/project-20/7?tab=files#comment-3");
    await app[way](A);
    assert.equal(app.here(), BOARD);
    app.visit("/my-tasks");
    await app[way](B);
    assert.equal(app.here(), "/detail/project-20/7?tab=files#comment-3");
    await app[way](A);
    assert.equal(app.here(), "/my-tasks");
  });

  test(`${way}: flag off always opens the Inbox and leaves storage alone`, async (t) => {
    const app = browser(t, { enabled: false });
    const stored = JSON.stringify({ 2: "/project?id=20" });
    app.localStorage.setItem(KEY, stored);
    app.visit(BOARD);
    await app[way](B);
    assert.deepEqual(app.page.landed, ["/inbox"]);
    assert.equal(app.localStorage.getItem(KEY), stored);
  });
}

test("a page the account cannot open is never saved", async (t) => {
  const app = browser(t);
  const title = document.body.appendChild(document.createElement("h1"));
  title.id = "unauthorized-title";
  app.visit("/project?id=99");
  await app.shortcut(B);
  title.remove();
  assert.deepEqual(app.saved(), {});
  app.visit("/unauthorized");
  await app.shortcut(A);
  assert.deepEqual(app.saved(), {});
  assert.equal(app.here(), "/inbox");
});

test("a saved page sets the sibling-switch guard so losing access cannot bounce back, and is tried once", async (t) => {
  const app = browser(t);
  app.localStorage.setItem(KEY, JSON.stringify({ 2: "/project?id=99" }));
  await app.shortcut(B);
  assert.equal(app.here(), "/project?id=99");
  assert.match(document.cookie, /\bht-account-switch-tried=1\b/);
  app.page.activeId = 1;
  await app.shortcut(B);
  assert.equal(app.here(), "/inbox");
});

for (const [from, saved, reloads] of [
  ["/project?id=15", "/project?id=15#c2", 1],
  ["/project?id=15#c2", "/project?id=15", 1],
  ["/project?id=15#c1", "/project?id=15#c2", 1],
  ["/project?id=15", "/project?id=15", 1],
  ["/project?id=15", "/project?id=16#c2", 0],
]) {
  test(`switching on ${from} to a saved ${saved} loads the new account's page`, async (t) => {
    const app = browser(t);
    app.localStorage.setItem(KEY, JSON.stringify({ 2: saved }));
    app.visit(from);
    await app.shortcut(B);
    assert.deepEqual([app.here(), app.page.reloads], [saved, reloads]);
  });
}

test("a failed switch stays put and keeps the target's saved page", async (t) => {
  const app = browser(t, { rejectSwitch: true });
  app.localStorage.setItem(KEY, JSON.stringify({ 2: "/project?id=20" }));
  app.visit(BOARD);
  await app.shortcut(B);
  assert.deepEqual([app.page.landed, app.saved()[2]], [[], "/project?id=20"]);
});

test("an explicit destination wins over the saved page", async (t) => {
  const app = browser(t);
  app.localStorage.setItem(KEY, JSON.stringify({ 2: "/my-tasks" }));
  await app.loadUi("src/lib/auth/accounts.ts").switchAccount("t2", "/project?id=15");
  assert.equal(app.here(), "/project?id=15");
});

test("a background tab sent to the Inbox does not touch any saved page", async (t) => {
  const app = browser(t);
  app.visit(BOARD);
  await app.shortcut(B);
  const saved = app.saved();
  app.visit("/project?id=77");
  document.cookie = `nookies_user=${encodeURIComponent('{"id":1}')}`;
  const { TicketAccountSwitchSlot } = loader({ "@/hooks/useFlag": { useFlag: () => true } })("src/lib/auth/ticketAccountSwitchSlot.tsx");
  await app.show(TicketAccountSwitchSlot);
  const event = new window.Event("storage");
  Object.assign(event, { key: "ht-active-account", newValue: "2" });
  window.dispatchEvent(event);
  assert.equal(app.here(), "/inbox");
  assert.deepEqual(app.saved(), saved);
});

test("signing out one account forgets only its page", async (t) => {
  const app = browser(t);
  const previousFetch = global.fetch;
  t.after(() => { global.fetch = previousFetch; });
  global.fetch = async () => Response.json({});
  app.localStorage.setItem(KEY, JSON.stringify({ 1: BOARD, 2: "/my-tasks" }));
  await app.show(app.loadUi("src/components/Modals/Settings/AccountsSection.tsx").default);
  const buttons = [...app.view.container.querySelectorAll("button")].filter((el) => /^(Sign out|Remove)$/.test(el.textContent.trim()));
  await React.act(async () => buttons.at(-1).click());
  assert.deepEqual(app.page.revoked, ["t2"]);
  assert.deepEqual(app.saved(), { 1: BOARD });
});

test("only in-app pages are accepted, and unreadable storage is ignored", (t) => {
  const app = browser(t);
  const route = load("src/lib/auth/accountLastRoute.ts", { "@/hooks/useFlag": {}, "@/lib/auth/accounts": {} });
  for (const path of ["/", "/inbox", BOARD, "/apiary", "/project?next=//evil.com"]) assert.equal(route.safeAccountReturnPath(path), path);
  for (const path of [
    null, 7, "", "inbox", "https://evil.com", "//evil.com", "/\\evil.com", "/\t/evil.com", "/.//evil.com", "/x/../login",
    "/login", "/LOGIN?x=1", "/signup", "/signout", "/logout", "/unauthorized", "/verify-email", "/api/tasks", "/auth/x",
    "/oauth/consent", "/share/abc", "/demo", `/${"a".repeat(2048)}`,
  ]) assert.equal(route.safeAccountReturnPath(path), null, String(path));
  for (const stored of ["{", "[]", "null", '{"2":"//evil.com"}', '{"2":5}']) {
    app.localStorage.setItem(KEY, stored);
    assert.equal(route.readRememberedAccountRoute(2), null, stored);
  }
  route.rememberAccountRoute(0, "/inbox");
  assert.deepEqual(app.saved(), { 2: 5 });
});
