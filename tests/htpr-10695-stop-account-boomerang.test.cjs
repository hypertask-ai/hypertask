const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");

const SITE = "https://app.hypertask.ai";
const GUARD = "ht-account-switch-tried";

function tab(t, pathname, { visibilityState = "visible", search = "" } = {}) {
  const old = { window: global.window, document: global.document, fetch: global.fetch };
  t.after(() => Object.assign(global, old));
  const events = [];
  const listeners = [];
  const storage = new Map();
  const store = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
  global.window = {
    location: { pathname, search, hash: "", reload: () => events.push("reload"), assign: (url) => events.push(url) },
    sessionStorage: store,
    localStorage: { ...store, setItem() {} },
    addEventListener: (_type, listener) => listeners.push(listener),
    removeEventListener() {},
  };
  global.document = {
    visibilityState,
    cookie: `nookies_user=${encodeURIComponent('{"id":2}')}`,
    getElementById: () => ({}),
    createElement: () => ({ append() {}, submit: () => events.push("submit") }),
    body: { append() {} },
  };
  global.fetch = async () => { events.push("fetch"); return new Response(JSON.stringify({ action: "stay" })); };
  return { events, storage, switchedElsewhere: (id) => listeners.forEach((listener) => listener({ key: "ht-active-account", newValue: String(id) })) };
}

const locator = () => load("src/lib/auth/ticketDetailLocator.ts");

for (const pathname of ["/project", "/detail/project-15/10616", "/chat/abc", "/agents/7", "/page/xyz", "/inbox/other"]) {
  test(`a tab on ${pathname} opens the inbox when another tab switches account`, (t) => {
    const page = tab(t, pathname, { search: "?id=15" });
    locator().syncSwitchedAccountTabs(1, () => {});
    page.switchedElsewhere(1);
    assert.deepEqual(page.events, []);
    page.switchedElsewhere(2);
    assert.deepEqual(page.events, ["/inbox"]);
  });
}

for (const pathname of ["/", "/inbox", "/inbox/", "/my-tasks", "/all-tasks", "/scheduled", "/calendar", "/chat", "/reminders", "/archived", "/settings", "/settings/profile", "/agents"]) {
  test(`a tab on ${pathname} reloads in place when another tab switches account`, (t) => {
    const page = tab(t, pathname);
    locator().syncSwitchedAccountTabs(1, () => {});
    page.switchedElsewhere(2);
    assert.deepEqual(page.events, ["reload"]);
  });
}

for (const [visibilityState, ticket, board] of [["hidden", [], []], ["visible", ["submit"], ["fetch"]]]) {
  test(`a ${visibilityState} tab ${ticket.length ? "can" : "never"} ask to switch account`, async (t) => {
    const detail = tab(t, "/detail/project-15/10616", { visibilityState });
    locator().submitTicketAccountSwitch("/detail/project-15/10616", () => detail.events.push("switcher"));
    assert.deepEqual(detail.events, ticket);
    const project = tab(t, "/project", { visibilityState, search: "?id=15" });
    await load("src/lib/auth/boardAccountSwitch.ts", { "@/lib/auth/accounts": { switchAccount: async () => project.events.push("switch") } }).submitBoardAccountSwitch(true);
    assert.deepEqual(project.events, board);
    assert.equal(project.storage.size, board.length);
  });
}

test("a board tab hidden while its switch request is in flight does not switch", async (t) => {
  const page = tab(t, "/project", { search: "?id=15" });
  global.fetch = async () => { document.visibilityState = "hidden"; return new Response(JSON.stringify({ action: "switch", sessionToken: "one" })); };
  await load("src/lib/auth/boardAccountSwitch.ts", { "@/lib/auth/accounts": { switchAccount: async () => page.events.push("switch") } }).submitBoardAccountSwitch(true);
  assert.deepEqual(page.events, []);
});

function setActiveHook(revoked) {
  const { legacyCookiePlugin } = load("src/lib/auth/legacyCookiePlugin.ts", {
    "@vercel/functions": {}, "@/lib/onboarding/emails/welcome": {}, "@/lib/onboarding/emails/agentNudge": {},
    "@/lib/auth/session": { SESSION_COOKIE: "ht_session" },
    "@/lib/auth/sessionRevocation": { revokeSessionToken: async (token) => { revoked.push(token); } },
    "@/lib/auth/slimUserCookie": {}, "@/lib/auth/themeCookie": {}, "@/lib/configs/auth.config": {}, "@/lib/themePreferences": {},
    "@/lib/prisma": {}, "@/utils/controllers/demo/adoptGuestBoards": {}, "@/utils/controllers/demo/resolveLoginBoard": {},
    "@/utils/controllers/users/provisionFirstWorkspace": {}, "@/lib/constants/constants": {},
  });
  const hook = legacyCookiePlugin().hooks.after.find((entry) => !entry.matcher({ path: "/sign-in/email" }));
  return (path, newSession) => hook.handler({ path, context: { newSession }, headers: new Headers({ cookie: "ht_session=old" }), returnHeaders: true });
}

test("a manual switch sets a guard that stops the server from switching back", async (t) => {
  const revoked = [];
  const run = setActiveHook(revoked);
  assert.equal((await run("/multi-session/set-active", null)).headers.get("set-cookie"), null);
  assert.deepEqual(revoked, []);
  const { headers } = await run("/multi-session/set-active", { user: { id: "2" }, session: {} });
  const cookie = headers.getSetCookie().find((value) => value.startsWith(`${GUARD}=1`));
  assert.match(cookie, /Max-Age=15/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /SameSite=Lax/i);
  assert.doesNotMatch(cookie, /HttpOnly/i);
  assert.deepEqual(revoked, ["old"]);
  assert.equal((await run("/sign-out", null)).headers.get("set-cookie"), null);

  const previous = process.env.BETTER_AUTH_ENABLED;
  process.env.BETTER_AUTH_ENABLED = "1";
  t.after(() => { if (previous === undefined) delete process.env.BETTER_AUTH_ENABLED; else process.env.BETTER_AUTH_ENABLED = previous; });
  for (const [jar, expected] of [[[], 1], [[cookie.split("=")[0]], 0]]) {
    const redirects = [];
    await load("src/lib/auth/accountSwitchRedirect.ts", {
      "next/headers": { cookies: async () => ({ get: (name) => (jar.includes(name) ? { value: "1" } : undefined) }), headers: async () => new Headers() },
      "next/navigation": { redirect: (url) => redirects.push(url) },
      "@/lib/auth/ticketAccountSwitch": {
        accountSwitchDestination: (path) => ({ path, target: {} }), accountSwitchHandoff: () => "signed",
        siblingAccountSwitch: async () => ({ action: "switch", sessionToken: "one" }),
      },
    }).switchToSiblingAccount(2, "/project?id=15");
    assert.equal(redirects.length, expected);
  }
});

for (const headers of [{ "next-router-prefetch": "1" }, { purpose: "prefetch" }, { "sec-purpose": "prefetch;prerender" }]) {
  test(`a link prefetch with ${Object.keys(headers)[0]} never switches account`, async () => {
    const unreachable = async () => { throw new Error("a prefetch must not reach the session"); };
    const { GET } = load("src/app/api/auth/ticket-account-switch/route.ts", {
      "next/server": {}, "@/lib/auth/ticketAccountSwitch": { accountSwitchDestination: unreachable },
      "@/lib/auth/ticketAccountSwitchRateLimit": {}, "@/lib/auth/betterAuth": { auth: { api: { setActiveSession: unreachable } } },
      "@/lib/auth/serverUser": { getServerCookieUser: unreachable }, "@/lib/auth/requestBaseUrl": {},
    });
    const response = await GET(new Request(`${SITE}/api/auth/ticket-account-switch?to=/project?id=15&h=signed`, { headers }));
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("location"), null);
  });
}
