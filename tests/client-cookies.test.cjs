const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const load = (document) => loadModule("src/lib/clientCookies.ts", {}, { globals: { document } });

test("parses encoded, quoted, duplicate and malformed cookie values", () => {
  const { parseClientCookies } = load({ cookie: 'user=%7B%22id%22%3A1%7D; quoted="hello%20world"; user=second; bad=%E0%A4; plus=a+b; empty=; missing; token=a=b' });
  assert.deepEqual(parseClientCookies(), {
    user: '{"id":1}', quoted: "hello world", bad: "%E0%A4", plus: "a+b", empty: "", token: "a=b",
  });
});

test("sets encoded values with browser cookie attributes", () => {
  const document = { cookie: "" };
  const { setClientCookie, parseClientCookies } = load(document);
  setClientCookie("user", '{"id":1}');
  assert.equal(document.cookie, "user=%7B%22id%22%3A1%7D");
  assert.deepEqual(parseClientCookies(), { user: '{"id":1}' });
  setClientCookie("tour", "a b;=", { maxAge: 60.9, path: "/project", sameSite: "lax", secure: true });
  assert.equal(document.cookie, "tour=a%20b%3B%3D; Max-Age=60; Path=/project; Secure; SameSite=Lax");
  setClientCookie("tour", "", { maxAge: 0, expires: new Date("2030-01-01T00:00:00Z"), sameSite: true });
  assert.equal(document.cookie, "tour=; Max-Age=0; Expires=Tue, 01 Jan 2030 00:00:00 GMT; SameSite=Strict");
  setClientCookie("tour", "yes", { sameSite: "none" });
  assert.equal(document.cookie, "tour=yes; SameSite=None");
  setClientCookie("tour", "yes", { sameSite: false });
  assert.equal(document.cookie, "tour=yes");
  assert.throws(() => setClientCookie("tour", "yes", { maxAge: Infinity }), TypeError);
});

test("destroys with negative max age while preserving scope", () => {
  const document = { cookie: "" };
  const { destroyClientCookie } = load(document);
  destroyClientCookie("tour", { path: "/project", maxAge: 60, sameSite: "strict", secure: true });
  assert.equal(document.cookie, "tour=; Max-Age=-1; Path=/project; Secure; SameSite=Strict");
  destroyClientCookie("tour");
  assert.equal(document.cookie, "tour=; Max-Age=-1");
});

test("server rendering returns no cookies and never writes", () => {
  const { parseClientCookies, setClientCookie, destroyClientCookie } = load(undefined);
  assert.deepEqual(parseClientCookies(), {});
  assert.doesNotThrow(() => setClientCookie("tour", "yes", { maxAge: Infinity }));
  assert.doesNotThrow(() => destroyClientCookie("tour"));
});
