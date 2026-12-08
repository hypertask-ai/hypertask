const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function withCookieJar(initial = "") {
  const writes = [];
  const document = {
    get cookie() { return initial; },
    set cookie(value) { writes.push(value); },
  };
  return { document, writes };
}

const PROFILE = {
  id: 42,
  displayName: "A & B",
  UserSetting: { notification: true },
};

test("modal readers decode previous board, theme and auth profile cookies", () => {
  const profile = encodeURIComponent(JSON.stringify(PROFILE));
  const { document } = withCookieJar(`previousBoard=project-15%7C%26%7Ctable; theme=graphite; nookies_user=${profile}`);
  const { parseClientCookies } = loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });

  assert.deepEqual(parseClientCookies(), {
    previousBoard: "project-15|&|table",
    theme: "graphite",
    nookies_user: JSON.stringify(PROFILE),
  });
});

test("modal auth cookies encode values and preserve maxAge, path and sameSite", () => {
  const { document, writes } = withCookieJar();
  const { setClientCookie } = loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });

  setClientCookie("nookies_user", JSON.stringify(PROFILE), {
    maxAge: 604800,
    path: "/",
    sameSite: "strict",
  });

  assert.deepEqual(writes, [
    `nookies_user=${encodeURIComponent(JSON.stringify(PROFILE))}; Max-Age=604800; Path=/; SameSite=Strict`,
  ]);
});

test("modal sign-out destroys previousBoard, theme and nookies_user at the root path", () => {
  const { document, writes } = withCookieJar();
  const { destroyClientCookie } = loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });

  for (const name of ["previousBoard", "theme", "nookies_user"]) {
    destroyClientCookie(name, { path: "/" });
  }

  assert.deepEqual(writes, [
    "previousBoard=; Max-Age=-1; Path=/",
    "theme=; Max-Age=-1; Path=/",
    "nookies_user=; Max-Age=-1; Path=/",
  ]);
});

test("modal auth cleanup expires funnel cookies", () => {
  const { document, writes } = withCookieJar();
  const { destroyClientCookie } = loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });

  for (const name of ["funnel", "funnel_tutorial_completed", "is_funnel_user"]) {
    destroyClientCookie(name);
  }

  assert.deepEqual(writes, [
    "funnel=; Max-Age=-1",
    "funnel_tutorial_completed=; Max-Age=-1",
    "is_funnel_user=; Max-Age=-1",
  ]);
});

test("written cookie values can be read back by modal consumers", () => {
  const { document, writes } = withCookieJar();
  const { setClientCookie } = loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });
  setClientCookie("previousBoard", "project-15|&|table", { maxAge: 6048000, path: "/" });
  setClientCookie("theme", "graphite", { maxAge: 604800, path: "/" });

  const jar = writes.map((write) => write.split(";")[0]).join("; ");
  const reader = loadModule("src/lib/clientCookies.ts", {}, {
    globals: { document: { cookie: jar } },
  });
  assert.deepEqual(reader.parseClientCookies(), {
    previousBoard: "project-15|&|table",
    theme: "graphite",
  });
});
