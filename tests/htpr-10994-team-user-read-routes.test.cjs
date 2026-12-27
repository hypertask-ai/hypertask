const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const shared = [
  ["teams/getAll", "POST", "teams/getAll", "json"],
  ["teams/getAllMinimal", "POST", "teams/getAllMinimal", "json"],
  ["teams/getAllSidebar", "POST", "teams/getAllSidebarOptimized", "json"],
  ["users/getById", "GET", "users/getById", "res"],
];

for (const [route, method, controller, field] of shared) {
  test(`${route} keeps its method, session, status and CLI log contract`, async () => {
    let session = null;
    let status = 200;
    const logs = [];
    const handlers = loadModule(`src/app/api/${route}/route.ts`, {
      "@/lib/auth/getSessionUser": { getSessionUser: async () => session },
      "@/lib/auth/desktopCliTokenUser": { logDesktopCliAuthorization: (...args) => logs.push(args.slice(1)) },
      [`@/utils/controllers/${controller}`]: { default: async (userId) => ({ status, [field]: [userId] }) },
    });
    const call = (verb) => handlers[verb](new Request(`https://example.invalid/api/${route}?userId=77`, { method: verb }));
    const refused = await call(method);
    assert.equal(refused.status, 401);
    assert.deepEqual(await refused.json(), { error: "Unauthorized", code: "SESSION_REQUIRED" });
    session = { userId: 7, source: "cli-bearer" };
    for (status of [200, 400]) {
      const response = await call(method);
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), [7]);
      assert.deepEqual(logs.pop(), ["shared-session", status, { url: `/api/${route}`, method }]);
    }
    for (const verb of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].filter((name) => name !== method)) {
      assert.equal((await call(verb)).status, 405);
    }
  });
}

test("getScrollSetting keeps its own 401 body and wraps the controller result in a 200", async () => {
  let session = null;
  const { GET } = loadModule("src/app/api/users/scrollSettings/getScrollSetting/route.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => session },
    "@/utils/controllers/scrollSetting/getScrollSetting": { default: async (userId) => ({ status: 500, res: [userId] }) },
  });
  const call = () => GET(new Request("https://example.invalid/api/users/scrollSettings/getScrollSetting"));
  const refused = await call();
  assert.equal(refused.status, 401);
  assert.deepEqual(await refused.json(), { message: "Unauthorized" });
  session = { userId: 7 };
  const response = await call();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 500, res: [7] });
});
