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
  displayName: "A & B |&| table",
  UserSetting: { notification: true },
};
const PROFILE_COOKIE = `nookies_user=${encodeURIComponent(JSON.stringify(PROFILE))}`;

test("archive, reminder and confirmation pages read the profile and previous board cookies", () => {
  const { document } = withCookieJar(`${PROFILE_COOKIE}; previousBoard=project-15%7C%26%7Ctable; theme=system`);
  const { parseClientCookies } = loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });

  const cookies = parseClientCookies();
  assert.deepEqual(JSON.parse(cookies.nookies_user), PROFILE);
  assert.equal(cookies.previousBoard, "project-15|&|table");
  assert.equal(cookies.theme, "system");
  assert.equal(cookies.missing, undefined);
});

test("page readers keep the first duplicate cookie and hand back undecodable values untouched", () => {
  const { document } = withCookieJar("nookies_user=first; nookies_user=second");
  const { parseClientCookies } = loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });
  assert.equal(parseClientCookies().nookies_user, "first");

  const broken = withCookieJar("nookies_user=%E0%A4%A");
  const reader = loadModule("src/lib/clientCookies.ts", {}, { globals: { document: broken.document } });
  assert.equal(reader.parseClientCookies().nookies_user, "%E0%A4%A");
});

test("server rendering reads and writes no cookies", () => {
  const { parseClientCookies, setClientCookie, destroyClientCookie } = loadModule("src/lib/clientCookies.ts");
  assert.deepEqual(parseClientCookies(), {});
  assert.doesNotThrow(() => setClientCookie("previousBoard", "project-15|&|table", { maxAge: 6048000, path: "/" }));
  assert.doesNotThrow(() => destroyClientCookie("nookies_user", { path: "/" }));
});

test("landing page writes previousBoard with the legacy lifetime and path", () => {
  const { document, writes } = withCookieJar();
  const { setClientCookie } = loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });
  setClientCookie("previousBoard", "project-15|&|table", { maxAge: 600 * 60 * 24 * 7, path: "/" });
  assert.deepEqual(writes, ["previousBoard=project-15%7C%26%7Ctable; Max-Age=6048000; Path=/"]);
});

test("invite page writes project, projectInvite and inviteKey for one week", () => {
  const { document, writes } = withCookieJar();
  const { setClientCookie } = loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });
  for (const [name, value] of [["project", "project-15"], ["projectInvite", "project-16"], ["inviteKey", "key abc"]]) {
    setClientCookie(name, value, { maxAge: 60 * 24 * 7, path: "/" });
  }
  assert.deepEqual(writes, [
    "project=project-15; Max-Age=10080; Path=/",
    "projectInvite=project-16; Max-Age=10080; Path=/",
    "inviteKey=key%20abc; Max-Age=10080; Path=/",
  ]);
});

test("notification banner writes the slim profile with the legacy lifetime and path", () => {
  const { document, writes } = withCookieJar();
  const { setClientCookie } = loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });
  setClientCookie("nookies_user", JSON.stringify(PROFILE), { maxAge: 600 * 60 * 24 * 7, path: "/" });
  assert.deepEqual(writes, [`nookies_user=${encodeURIComponent(JSON.stringify(PROFILE))}; Max-Age=6048000; Path=/`]);
});

test("written cookies read back to the same values the pages consume", () => {
  const { document, writes } = withCookieJar();
  const { setClientCookie } = loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });
  const values = { previousBoard: "project-15|&|table", nookies_user: JSON.stringify(PROFILE), inviteKey: "key abc" };
  setClientCookie("previousBoard", values.previousBoard, { maxAge: 6048000, path: "/" });
  setClientCookie("nookies_user", values.nookies_user, { maxAge: 6048000, path: "/" });
  setClientCookie("inviteKey", values.inviteKey, { maxAge: 10080, path: "/" });
  const jar = writes.map((write) => write.split(";")[0]).join("; ");
  const reader = loadModule("src/lib/clientCookies.ts", {}, {
    globals: { document: { get cookie() { return jar; }, set cookie(_) {} } },
  });
  assert.deepEqual(reader.parseClientCookies(), values);
});

test("root page destroys the four session cookies exactly like the legacy helper", () => {
  const { document, writes } = withCookieJar();
  const { destroyClientCookie } = loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });
  for (const name of ["nookies_user", "previousBoard", "theme", "signup_source"]) {
    destroyClientCookie(name, { path: "/" });
  }
  assert.deepEqual(writes, [
    "nookies_user=; Max-Age=-1; Path=/",
    "previousBoard=; Max-Age=-1; Path=/",
    "theme=; Max-Age=-1; Path=/",
    "signup_source=; Max-Age=-1; Path=/",
  ]);
});
