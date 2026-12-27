const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const stubs = {};

function stubModule(relativePath, exports) {
  stubs[`@/${relativePath.replace(/^src\//, "").replace(/\.ts$/, "")}`] = exports;
}

process.env.SESSION_SECRET = "get-first-project-test-secret";

stubModule("src/lib/auth/getSessionUser.ts", {
  getSessionUser: async () => null,
});

const controllerCalls = [];
stubModule("src/utils/controllers/projects/getFirst.ts", {
  default: async (userId) => {
    controllerCalls.push(userId);
    return { status: 200, json: { id: 42 } };
  },
});

const options = { cache: new Map() };
const { signSession, SESSION_COOKIE } = loadModule(
  "src/lib/auth/session.ts",
  stubs,
  options,
);
const { GET } = loadModule("src/app/api/projects/getFirst/route.ts", stubs, options);

function getFirst(cookies) {
  const cookie = Object.entries(cookies).map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("; ");
  return GET(new Request("https://app.hypertask.ai/api/projects/getFirst", { headers: { cookie } }));
}

test.beforeEach(() => {
  controllerCalls.length = 0;
});

test("getFirst rejects requests without a signed session", async () => {
  const response = await getFirst({ nookies_user: JSON.stringify({ id: 999 }) });

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    error: "Unauthorized",
    code: "SESSION_REQUIRED",
  });
  assert.deepEqual(controllerCalls, []);
});

test("getFirst uses the signed session when the client user cookie has no id", async () => {
  const token = signSession({ id: 6 });

  const response = await getFirst({
    [SESSION_COOKIE]: token,
    nookies_user: JSON.stringify({}),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: 42 });
  assert.deepEqual(controllerCalls, [6]);
});

test("getFirst ignores a spoofed client user id", async () => {
  const token = signSession({ id: 6 });

  const response = await getFirst({
    [SESSION_COOKIE]: token,
    nookies_user: JSON.stringify({ id: 999 }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(controllerCalls, [6]);
});
