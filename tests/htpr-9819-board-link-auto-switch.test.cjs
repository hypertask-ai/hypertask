const assert = require("node:assert/strict");
const test = require("node:test");
const { loader, mount, React } = require("./helpers/htpr-7260-ui.cjs");
const SITE = "https://app.hypertask.ai";
const LINK = "/project?id=42&view=table&filter=open#row-7";
const request = (body = { projectId: 42 }, origin = SITE) => new Request(`${SITE}/api/auth/ticket-account-switch`, {
  method: "POST", headers: { origin, cookie: "device=signed", "content-type": "application/json" }, body: JSON.stringify(body),
});

function harness() {
  const state = { enabled: true, userId: 1, exists: true, status: "Normal", allowed: [2], token: "second", expiresAt: new Date(Date.now() + 60_000), listed: 0, queries: [], activated: [], redirects: [], reloads: 0, requests: 0, claims: 0 };
  const noop = () => {};
  const mocks = {
    "server-only": {},
    "@/lib/prisma": { default: {
      project: { findFirst: async ({ where, select }) => {
        state.queries.push({ where, select });
        const accessible = where.OR?.some(branch => state.allowed.includes(branch.ownerId) || state.allowed.includes(branch.members?.some?.userId));
        if (where.id !== 42 || !state.exists || (where.status && where.status !== state.status) || !accessible) return null;
        return { id: 42, title: "Private board", teamId: "team", team: null, project_view: { allViews: [] } };
      } },
      betterAuthSession: { findFirst: async ({ where }) => state.token === where.token && where.userId === 2 && state.expiresAt > where.expiresAt.gt ? { userId: 2 } : null },
    } },
    "@prisma/client": { Status: { Normal: "Normal", Deleted: "Deleted" }, Prisma: {}, ViewVisibility: { Public: "Public", Private: "Private" } },
    "@/lib/auth/crossTeamContext": { crossTeamRequestFence: () => null },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => true },
    "@/lib/agents/publicAgent": {}, "@/lib/cycles": {}, "@/lib/agents/visibility": {},
    "@/utils/controllers/notifications/visibleInboxScope": {}, "@/utils/controllers/taskDetail/load": {},
    "@/lib/auth/serverUser": { getServerCookieUser: async () => state.userId ? { id: state.userId } : null },
    "@/lib/flags": { isFeatureEnabled: async key => key === "htpr-9819-board-link-auto-switch" && state.enabled },
    "@/lib/flags/keys": { HTPR_7799_PROJECT_ENTRY_FLAG: "htpr-7799-project-entry" },
    "@/lib/auth/requestBaseUrl": { getRequestBaseUrl: () => SITE },
    "@/lib/auth/qaLoginRateLimit": { getQaLoginClientIp: () => "203.0.113.4" },
    "@/lib/redis": { getRedis: async () => ({ eval: async () => [++state.claims, state.claims] }) },
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/auth/betterAuth": { auth: { api: {
      listDeviceSessions: async ({ headers }) => { state.listed++; assert.equal(headers.get("cookie"), "device=signed"); return [{ user: { id: 2 }, session: { token: "second" } }]; },
      setActiveSession: async () => { throw new Error("Board switching must use the client account bridge"); },
    } } },
    nookies: {}, "@/lib/configs/auth.config": {},
    "@/lib/auth/betterAuthClient": { authClient: { multiSession: { setActive: async ({ sessionToken }) => { state.activated.push(sessionToken); return {}; } } } },
    "@/store": {},
    "@/lib/state": { useRecoilState: () => [false, noop], useRecoilValue: () => ({ id: state.userId }), useSetRecoilState: () => noop },
    "@/hooks/useFlag": { useFlag: key => key === "htpr-9819-board-link-auto-switch" && state.enabled },
    "@/utils/api/Homepage": {}, "@/lib/firstScreen/returnToFirstBoard": {},
    "@/hooks/MultiPages/HTC/useSignout": { useSignout: () => ({ handleHardReset: noop }) },
    "next/head": { default: () => null }, "lucide-react": { CircleAlert: () => null },
    "next/navigation": { usePathname: () => "/project", useSearchParams: () => search, useRouter: () => ({ replace: noop }) },
    "next/headers": { cookies: async () => ({ get: key => key === "nookies_user" ? { value: JSON.stringify({ id: state.userId }) } : undefined }) },
    "@/lib/auth/session": { verifySession: () => ({ id: state.userId }) },
    "@/lib/firstScreen/serverBoardDocument": { getServerBoardDocument: async () => null },
    "@/lib/boardBootstrap/earlyBoardBootstrap": { buildEarlyBoardBootstrapScript: () => "" },
    "@/utils/controllers/projects/getFirst": {}, "./NoBoardsEmptyState": {},
    "./LandingPage": { default: () => React.createElement("div", null, "Board loaded") },
  };
  const search = new URLSearchParams("id=42&view=table");
  const load = loader(mocks);
  const route = load("src/app/api/auth/ticket-account-switch/route.ts").POST;
  const previous = process.env.BETTER_AUTH_ENABLED;
  process.env.BETTER_AUTH_ENABLED = "1";
  return { state, load, route, restore: () => { if (previous === undefined) delete process.env.BETTER_AUTH_ENABLED; else process.env.BETTER_AUTH_ENABLED = previous; } };
}

async function boardPage(app) {
  return app.load("src/app/[...boardURL]/page.tsx").default({ params: Promise.resolve({ boardURL: ["project"] }), searchParams: Promise.resolve({ id: "42", view: "table" }) });
}

async function browser(app, run) {
  const old = { window: global.window, document: global.document, fetch: global.fetch };
  const storage = new Map();
  global.window = {
    location: {
      pathname: "/project", search: "?id=42&view=table&filter=open", hash: "#row-7", assign: url => app.state.redirects.push(url),
      reload() { app.state.reloads++; app.state.redirects.push(this.pathname + this.search + this.hash); },
    },
    sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
  };
  global.document = { cookie: `nookies_user=${encodeURIComponent('{"id":1}')}`, getElementById: () => ({}) };
  global.fetch = async (url, options) => { app.state.requests++; assert.equal(url, "/api/auth/ticket-account-switch"); return app.route(request(JSON.parse(options.body))); };
  try { await run(app.load("src/lib/auth/boardAccountSwitch.ts").submitBoardAccountSwitch, storage); }
  finally { Object.assign(global, old); app.restore(); }
}

test("still allowed: an accessible board renders normally without probing or switching", async () => {
  const app = harness();
  const view = mount();
  const oldFetch = global.fetch;
  global.fetch = async () => { app.state.requests++; throw new Error("An accessible board must not probe"); };
  try {
    app.state.allowed = [1, 2];
    await view.render(await boardPage(app));
    assert.match(view.container.textContent, /Board loaded/);
    assert.equal(view.container.querySelector("#unauthorized-title"), null);
    assert.equal(app.state.listed, 0);
    assert.equal(app.state.requests, 0);
    assert.deepEqual(await (await app.route(request())).json(), { action: "stay" });
    assert.deepEqual(app.state.activated, []);
  } finally { global.fetch = oldFetch; view.close(); app.restore(); }
});

for (const link of ["/project?id=42&view=table", LINK]) test(`the verified second account opens ${link} without losing the URL`, async () => {
  const app = harness();
  const response = await app.route(request({ projectId: 42, sessionToken: "forged", userId: 99 }));
  assert.deepEqual(await response.json(), { action: "switch", sessionToken: "second" });
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.deepEqual(app.state.queries[1], { where: { id: 42, status: "Normal", teamId: { not: null }, OR: [{ ownerId: 2 }, { members: { some: { userId: 2, agentId: null } } }] }, select: { id: true } });
  await browser(app, async submit => {
    const url = new URL(link, SITE);
    Object.assign(window.location, { pathname: url.pathname, search: url.search, hash: url.hash });
    await submit(true);
    assert.deepEqual(app.state.activated, ["second"]);
    assert.deepEqual(app.state.redirects, [link]);
    assert.equal(app.state.reloads, 1);
  });
});

for (const scenario of ["no access", "missing", "invalid", "expired", "archived", "deleted", "flag off", "signed out"]) {
  test(`still denied: ${scenario} returns no board information or matching token`, async () => {
    const app = harness();
    if (scenario === "no access") app.state.allowed = [];
    if (scenario === "missing") app.state.exists = false;
    if (scenario === "invalid") app.state.token = "different";
    if (scenario === "expired") app.state.expiresAt = new Date(0);
    if (scenario === "archived") app.state.status = "Archive";
    if (scenario === "deleted") app.state.status = "Deleted";
    if (scenario === "flag off") app.state.enabled = false;
    if (scenario === "signed out") app.state.userId = null;
    try {
      assert.deepEqual(await (await app.route(request())).json(), { action: "stay" });
      if (["invalid", "expired", "flag off", "signed out"].includes(scenario)) assert.equal(app.state.queries.length, 0);
      if (["flag off", "signed out"].includes(scenario)) assert.equal(app.state.listed, 0);
      await browser(app, async submit => {
        await submit(app.state.enabled);
        assert.deepEqual(app.state.activated, []);
        assert.deepEqual(app.state.redirects, []);
      });
    } finally { app.restore(); }
  });
}

for (const enabled of [true, false]) test(`the denied board keeps its normal screen with the flag ${enabled ? "on" : "off"}`, async () => {
  const app = harness();
  app.state.allowed = [];
  app.state.enabled = enabled;
  const view = mount();
  const oldFetch = global.fetch;
  window.history.replaceState({}, "", "/project?id=42&view=table");
  document.cookie = `nookies_user=${encodeURIComponent('{"id":1}')}`;
  global.fetch = async (_url, options) => { app.state.requests++; return app.route(request(JSON.parse(options.body))); };
  try {
    await view.render(await boardPage(app));
    assert.match(view.container.querySelector("#unauthorized-title").textContent, /This board or ticket is unavailable/);
    assert.match(view.container.textContent, /ask a board member to invite you/);
    assert.equal(app.state.requests, enabled ? 1 : 0);
    assert.deepEqual(app.state.activated, []);
  } finally { global.fetch = oldFetch; view.close(); app.restore(); }
});

test("flag off skips probing, and the shared freshness guard prevents switch reload loops", async () => {
  const app = harness();
  await browser(app, async (submit, storage) => {
    await submit(false);
    assert.equal(app.state.requests, 0);
    document.getElementById = () => null;
    await submit(true);
    assert.equal(app.state.requests, 0);
    document.getElementById = () => ({});
    await submit(true);
    window.location.search = "?id=42&view=kanban";
    await submit(true);
    assert.equal(app.state.requests, 1);
    assert.deepEqual(app.state.redirects, [LINK]);
    storage.set("board-account-switch:42", String(Date.now() - 6 * 60_000));
    await submit(true);
    assert.equal(app.state.requests, 2);
  });
});

test("cross-origin, malformed ids and the shared rate limit cannot probe board access", async () => {
  const app = harness();
  try {
    assert.deepEqual(await (await app.route(request({ projectId: 42 }, "https://evil.test"))).json(), { action: "stay" });
    for (const projectId of [0, -1, "42", 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.deepEqual(await (await app.route(request({ projectId }))).json(), { action: "stay" });
    }
    assert.equal(app.state.listed, 0);
    assert.equal(app.state.queries.length, 0);
    app.state.claims = 30;
    assert.deepEqual(await (await app.route(request())).json(), { action: "stay" });
    assert.equal(app.state.listed, 0);
    assert.equal(app.state.queries.length, 0);
  } finally { app.restore(); }
});
