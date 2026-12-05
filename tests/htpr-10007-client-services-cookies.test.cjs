const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

for (const savedTheme of [undefined, "graphite", "unknown"]) {
  test(`client authentication preserves cookie values and options with theme ${savedTheme}`, async () => {
    const writes = [];
    const document = {
      get cookie() { return savedTheme ? `theme=${savedTheme}` : ""; },
      set cookie(value) { writes.push(value); },
    };
    const { AuthService } = loadModule("src/lib/services/authService.ts", {
      "@/utils/controllers/users/update_or_create_user": { default: () => assert.fail("unexpected user update") },
      "@/lib/configs/auth.config": { default: { cookies: {
        theme: "theme", maxAge: 604800,
        options: { path: "/", secure: () => true, sameSite: "strict" },
      } } },
    }, { globals: { document } });
    const user = { id: 42, displayName: "Cookie User", UserSetting: { onboardingTourStatus: true, snippets: ["large"] } };
    await AuthService.setClientAuthCookies(user, { id: 15 }, "table");
    const profile = encodeURIComponent(JSON.stringify({ id: 42, displayName: "Cookie User", UserSetting: { onboardingTourStatus: true } }));
    assert.deepEqual(writes, [
      "previousBoard=project-15%7C%26%7Ctable; Max-Age=6048000; Path=/",
      ...(savedTheme === "graphite" ? [] : ["theme=system; Max-Age=604800; Path=/; Secure; SameSite=Strict"]),
      `nookies_user=${profile}; Max-Age=6048000; Path=/`,
    ]);
  });
}

test("current user cookies decode profile data and preserve the demo fallback", () => {
  const document = { cookie: "" };
  const { getCurrentUserFromCookies } = loadModule("src/utils/getCurrentUser.ts", {}, { globals: { document } });
  const demo = getCurrentUserFromCookies();
  assert.equal(demo.id, 0);
  document.cookie = `nookies_user=${encodeURIComponent(JSON.stringify({ id: 42, displayName: "A & B" }))}`;
  assert.deepEqual(getCurrentUserFromCookies(), { id: 42, displayName: "A & B" });
  document.cookie = "nookies_user=invalid";
  assert.deepEqual(getCurrentUserFromCookies(), demo);
});
