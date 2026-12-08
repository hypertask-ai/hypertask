const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");

process.env.BETTER_AUTH_ENABLED = "1";
process.env.SESSION_SECRET = "test-session-secret";
const SITE = "https://app.hypertask.ai";

function harness({ open = [3], sessions = [3, 2], verified = { 2: "t2", 3: "t3" }, guard = false } = {}) {
  const state = { activated: [], redirects: [], listed: 0 };
  const mocks = {
    "next/server": { NextResponse: { redirect: (url, status) => new Response(null, { status, headers: { location: String(url) } }) } },
    "next/headers": { cookies: async () => ({ get: (name) => (guard && name === "ht-account-switch-tried" ? { value: "1" } : undefined) }), headers: async () => new Headers() },
    "next/navigation": { redirect: (url) => state.redirects.push(url) },
    "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 1 }) },
    "@/lib/flags": { isFeatureEnabled: async () => true },
    "@/lib/auth/requestBaseUrl": { getRequestBaseUrl: () => SITE },
    "@/lib/auth/ticketAccountSwitchRateLimit": { getTicketAccountSwitchClientIp: () => "203.0.113.4", claimTicketAccountSwitchAttempt: async () => ({ allowed: true }) },
    "@/lib/auth/betterAuth": { auth: { api: {
      listDeviceSessions: async () => { state.listed++; return [1, ...sessions].map((id) => ({ user: { id: String(id) }, session: { token: `t${id}` } })); },
      setActiveSession: async ({ body }) => { state.activated.push(body.sessionToken); return new Response(null, { headers: { "set-cookie": `session=${body.sessionToken}` } }); },
    } } },
    "@/lib/prisma": { default: {
      betterAuthSession: { findFirst: async ({ where }) => (verified[where.userId] === where.token ? { userId: where.userId } : null) },
      project: { findFirst: async ({ where }) => (open.includes(where.viewer) ? { id: where.id } : null) },
      task: { findFirst: async ({ where }) => (where.viewer === undefined || open.includes(where.viewer) ? { id: 7 } : null) },
      taskNumberAlias: { findUnique: async () => null },
    } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (viewer) => ({ viewer }) },
    "@/utils/controllers/taskDetail/load": { taskWhere: (slug, viewer) => ({ ...slug, viewer }), parseDetailSlug: ([, index]) => ({ projectId: 15, uniqueIndex: Number(index) }) },
    "@prisma/client": { Status: { Deleted: "Deleted" } },
  };
  const route = load("src/app/api/auth/ticket-account-switch/route.ts", mocks);
  const page = load("src/lib/auth/accountSwitchRedirect.ts", mocks);
  const handoff = load("src/lib/auth/ticketAccountSwitch.ts", mocks).accountSwitchHandoff;
  const follow = (url, headers = {}) => route.GET(new Request(new URL(url, SITE), { headers }));
  const get = (to, headers, h = handoff(1, to)) => follow(`/api/auth/ticket-account-switch?to=${encodeURIComponent(to)}&h=${encodeURIComponent(h)}`, headers);
  return { state, get, follow, handoff, open: (to) => page.switchToSiblingAccount(1, to) };
}

for (const to of ["/project?id=15&view=table", "/detail/project-15/99"]) test(`still allowed: ${to} opens with the verified sibling in one 303`, async () => {
  const app = harness();
  await app.open(to);
  const url = new URL(app.state.redirects[0], SITE);
  assert.deepEqual([app.state.redirects.length, url.pathname, url.searchParams.get("to")], [1, "/api/auth/ticket-account-switch", to]);
  const response = await app.follow(url);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), SITE + to);
  const cookies = response.headers.getSetCookie().join("\n");
  assert.match(cookies, /session=t3\n[^]*previousBoard=project-15\|&\|; Path=\/; Max-Age=604800; SameSite=Lax/);
  assert.match(cookies, /ht-account-switch-tried=1/);
  assert.doesNotMatch(cookies, /ticket-account-switched/);
  assert.deepEqual(app.state.activated, ["t3"]);
});

test("now refused: a missing, tampered, expired, other-user or other-link handoff never switches", async () => {
  const app = harness();
  const to = "/project?id=15";
  const valid = app.handoff(1, to);
  const expired = app.handoff(1, to, Math.floor(Date.now() / 1000) - 1);
  for (const h of ["", `${valid}x`, valid.slice(0, -1) + (valid.endsWith("A") ? "B" : "A"), expired, app.handoff(3, to), app.handoff(1, "/project?id=16")]) {
    const response = await app.get(to, {}, h);
    assert.equal(response.headers.get("location"), SITE + to);
    assert.doesNotMatch(response.headers.getSetCookie().join("\n"), /session=|previousBoard/);
  }
  assert.equal((await app.follow(`/api/auth/ticket-account-switch?to=${encodeURIComponent(to)}`)).headers.get("location"), SITE + to);
  assert.deepEqual([app.state.listed, app.state.activated], [0, []]);
});

test("still allowed: several accounts that can open the link always pick the same one, never a chooser", async () => {
  for (const sessions of [[3, 2], [2, 3]]) {
    const app = harness({ open: [2, 3], sessions });
    await app.get("/project?id=15");
    await app.get("/detail/project-15/99");
    assert.deepEqual(app.state.activated, ["t2", "t2"]);
  }
});

test("still allowed: an account that can already open the link stays put", async () => {
  const app = harness({ open: [1, 3] });
  await app.open("/detail/project-15/99");
  await app.get("/project?id=15");
  assert.deepEqual(app.state.redirects, []);
  assert.deepEqual(app.state.activated, []);
});

test("now refused: outside or malformed destinations land on the inbox without switching", async () => {
  const app = harness();
  for (const to of ["https://evil.test/project?id=15", "//evil.test/project?id=15", "/\t/evil.test/project?id=15", "/\\evil.test", "/project?id=0", "/project?id=1e3", "/settings"]) {
    await app.open(to);
    assert.equal((await app.get(to)).headers.get("location"), `${SITE}/inbox`);
  }
  assert.equal(app.state.listed, 0);
  assert.deepEqual(app.state.redirects, []);
  assert.deepEqual(app.state.activated, []);
});

test("now refused: an unverified sibling or a cross-site subresource never switches", async () => {
  const unverified = harness({ verified: { 3: "stolen" } });
  await unverified.open("/project?id=15");
  await unverified.get("/project?id=15");
  assert.deepEqual([unverified.state.redirects, unverified.state.activated], [[], []]);
  const image = harness();
  await image.get("/project?id=15", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" });
  assert.deepEqual([image.state.listed, image.state.activated], [0, []]);
});

test("now refused: the loop guard cookie leaves the plain unavailable page", async () => {
  const app = harness({ guard: true });
  await app.open("/project?id=15");
  assert.deepEqual([app.state.redirects, app.state.listed], [[], 0]);
});

for (const [pathname, flags, hidden] of [["/project", ["htpr-9819-board-link-auto-switch"], true], ["/detail/project-15/99", ["htpr-9621-auto-switch-account"], true], ["/detail/project-15/99", ["htpr-9819-board-link-auto-switch"], false]]) test(`the unavailable page at ${pathname} with ${flags} ${hidden ? "hides" : "keeps"} the switch button`, () => {
  const noop = () => {};
  const Page = loader({
    "@/store": {}, "@/lib/state": { useRecoilState: () => [false, noop], useRecoilValue: () => ({ email: "member@example.com" }), useSetRecoilState: () => noop },
    "@/hooks/useFlag": { useFlag: (key) => flags.includes(key) }, "@/utils/api/Homepage": {}, "@/hooks/MultiPages/HTC/useSignout": { useSignout: () => ({}) },
    "next/head": { default: () => null }, "next/navigation": { useRouter: () => ({}), usePathname: () => pathname },
  })("src/app/unauthorized/page.tsx").default;
  const view = mount();
  try {
    view.render(React.createElement(Page));
    assert.match(view.container.textContent, /Signed in as member@example\.com/);
    assert.equal(/Switch account/.test(view.container.textContent), !hidden);
  } finally { view.close(); }
});

test("still allowed: the slot silently records the active account for every tab, with no flags and no toast", () => {
  const toasts = [];
  const Slot = loader({ "react-hot-toast": { default: (message) => toasts.push(message) } })("src/lib/auth/ticketAccountSwitchSlot.tsx").TicketAccountSwitchSlot;
  const view = mount();
  try {
    document.cookie = `nookies_user=${encodeURIComponent(JSON.stringify({ id: 3 }))}; Path=/; Secure; SameSite=Lax`;
    view.render(React.createElement(Slot));
    assert.equal(window.localStorage.getItem("ht-active-account"), "3");
    assert.deepEqual(toasts, []);
  } finally { view.close(); }
});
