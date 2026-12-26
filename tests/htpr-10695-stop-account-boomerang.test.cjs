const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");

const SITE = "https://app.hypertask.ai";
const FLAG = "htpr-10695-stop-account-boomerang";

function openTab(t, pathname, enabled) {
  const old = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, old));
  const events = [];
  const listeners = new Set();
  const local = new Map();
  global.window = {
    location: { pathname, search: "?id=15", hash: "", reload: () => events.push("reload"), assign: (url) => events.push(url) },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    localStorage: { getItem: (key) => local.get(key) ?? null, setItem: (key, value) => local.set(key, value) },
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
  };
  global.document = { cookie: `nookies_user=${encodeURIComponent('{"id":2}')}` };
  let close;
  let loadedUserId;
  const { TicketAccountSwitchSlot: render } = load("src/lib/auth/ticketAccountSwitchSlot.tsx", {
    react: {
      useState: (initial) => [loadedUserId ??= initial()],
      useEffect: (run) => { close?.(); close = run(); },
    },
    "@/hooks/useFlag": { useFlag: (key) => key === FLAG && enabled },
  });
  render();
  const activate = (id, key = "ht-active-account") => listeners.forEach((listener) => listener({ key, newValue: String(id) }));
  return { events, local, listeners, activate, render, close: () => close() };
}

const ACCOUNT_PAGES = ["/project", "/detail/project-15/10616", "/chat/abc", "/agents/7", "/page/xyz", "/inbox/other"];
const SHARED_PAGES = ["/", "/inbox", "/inbox/", "/my-tasks", "/all-tasks", "/scheduled", "/calendar", "/chat", "/reminders", "/archived", "/settings", "/settings/profile", "/agents"];

for (const [enabled, pathname, expected] of [
  ...ACCOUNT_PAGES.map((path) => [true, path, "/inbox"]),
  ...SHARED_PAGES.map((path) => [true, path, "reload"]),
  ...[...ACCOUNT_PAGES, ...SHARED_PAGES].map((path) => [false, path, "reload"]),
]) {
  test(`flag ${enabled ? "on" : "off"}: a background tab on ${pathname} gets ${expected} after a switch elsewhere`, (t) => {
    const tab = openTab(t, pathname, enabled);
    assert.equal(tab.local.get("ht-active-account"), "2");
    tab.activate(2);
    tab.activate(1, "another-key");
    assert.deepEqual(tab.events, []);
    tab.activate(1);
    assert.deepEqual(tab.events, [expected]);
    tab.close();
    assert.equal(tab.listeners.size, 0);
  });
}

test("a background tab that redraws after the cookie changes still leaves the old account's board", (t) => {
  const tab = openTab(t, "/project", true);
  document.cookie = `nookies_user=${encodeURIComponent('{"id":1}')}`;
  tab.render();
  assert.equal(tab.local.get("ht-active-account"), "2");
  tab.activate(1);
  assert.deepEqual(tab.events, ["/inbox"]);
});

function manualSwitch() {
  const { legacyCookiePlugin } = load("src/lib/auth/legacyCookiePlugin.ts", {
    "@vercel/functions": {}, "@/lib/onboarding/emails/welcome": {}, "@/lib/onboarding/emails/agentNudge": {},
    "@/lib/auth/session": { SESSION_COOKIE: "ht_session" }, "@/lib/auth/sessionRevocation": { revokeSessionToken: async () => {} },
    "@/lib/auth/slimUserCookie": {}, "@/lib/auth/themeCookie": {}, "@/lib/configs/auth.config": {}, "@/lib/themePreferences": {},
    "@/lib/prisma": {}, "@/utils/controllers/demo/adoptGuestBoards": {}, "@/utils/controllers/demo/resolveLoginBoard": {},
    "@/utils/controllers/users/provisionFirstWorkspace": {}, "@/lib/constants/constants": {},
  });
  const path = "/multi-session/set-active";
  const hook = legacyCookiePlugin().hooks.after.find((entry) => entry.matcher({ path }) && !entry.matcher({ path: "/sign-in/email" }));
  return hook.handler({ path, context: { newSession: { user: { id: "2" }, session: {} } }, headers: new Headers({ cookie: "ht_session=old" }), returnHeaders: true });
}

for (const to of ["/project?id=15", "/detail/project-15/10616"]) {
  test(`right after a manual switch, deliberately opening ${to} still reaches the account that has access`, async (t) => {
    const previous = process.env.BETTER_AUTH_ENABLED;
    process.env.BETTER_AUTH_ENABLED = "1";
    t.after(() => { if (previous === undefined) delete process.env.BETTER_AUTH_ENABLED; else process.env.BETTER_AUTH_ENABLED = previous; });
    const { headers } = await manualSwitch();
    const jar = new Map(headers.getSetCookie().map((cookie) => cookie.split(";")[0].split("=")));
    const redirects = [];
    await load("src/lib/auth/accountSwitchRedirect.ts", {
      "next/headers": { cookies: async () => ({ get: (name) => (jar.has(name) ? { value: jar.get(name) } : undefined) }), headers: async () => new Headers() },
      "next/navigation": { redirect: (url) => redirects.push(url) },
      "@/lib/auth/ticketAccountSwitch": {
        accountSwitchDestination: (path) => ({ path, target: {} }), accountSwitchHandoff: () => "signed",
        siblingAccountSwitch: async () => ({ action: "switch", sessionToken: "one" }),
      },
    }).switchToSiblingAccount(2, to);
    assert.deepEqual(redirects, [`/api/auth/ticket-account-switch?to=${encodeURIComponent(to)}&h=signed`]);
  });
}

async function followSwitchLink(headers, enabled) {
  const activated = [];
  const { GET } = load("src/app/api/auth/ticket-account-switch/route.ts", {
    "next/server": { NextResponse: { redirect: (url, status) => new Response(null, { status, headers: { location: String(url) } }) } },
    "@/lib/flags": { HTPR_10695_STOP_ACCOUNT_BOOMERANG_FLAG: FLAG, isFeatureEnabled: async (key, userId) => key === FLAG && userId === 2 && enabled },
    "@/lib/auth/ticketAccountSwitch": {
      accountSwitchDestination: (path) => ({ path, target: { kind: "board", projectId: 15 } }), accountSwitchHandoffValid: () => true,
      siblingAccountSwitch: async () => ({ action: "switch", sessionToken: "one" }),
    },
    "@/lib/auth/ticketAccountSwitchRateLimit": { getTicketAccountSwitchClientIp: () => "203.0.113.4", claimTicketAccountSwitchAttempt: async () => ({ allowed: true }) },
    "@/lib/auth/betterAuth": { auth: { api: { setActiveSession: async ({ body }) => {
      activated.push(body.sessionToken);
      return new Response(null, { headers: { "set-cookie": "session=one" } });
    } } } },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 2 }) }, "@/lib/auth/requestBaseUrl": {},
  });
  const response = await GET(new Request(`${SITE}/api/auth/ticket-account-switch?to=${encodeURIComponent("/project?id=15")}&h=signed`, { headers }));
  return { response, activated };
}

for (const headers of [{ "next-router-prefetch": "1" }, { purpose: "prefetch" }, { "sec-purpose": "prefetch;prerender" }]) {
  test(`a link prefetch with ${Object.keys(headers)[0]} switches account only while the flag is off`, async () => {
    const on = await followSwitchLink(headers, true);
    assert.deepEqual([on.response.status, on.response.headers.get("set-cookie"), on.activated], [204, null, []]);
    const off = await followSwitchLink(headers, false);
    assert.deepEqual([off.response.status, off.activated], [303, ["one"]]);
  });
}

test("a clicked switch link switches account with the flag on or off", async () => {
  for (const enabled of [true, false]) {
    const { response, activated } = await followSwitchLink({}, enabled);
    assert.deepEqual([response.status, activated], [303, ["one"]]);
  }
});
