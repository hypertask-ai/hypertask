const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function harness(route, stubs) {
  const state = { session: null };
  const handlers = loadModule(`src/app/api/${route}/route.ts`, {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => state.session },
    "@/lib/auth/desktopCliTokenUser": { logDesktopCliAuthorization: () => {} },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (userId) => ({ userId }) },
    ...stubs,
  });
  const call = async (method, { query = "" } = {}) => {
    const response = await handlers[method](new Request(`https://example.invalid/api/${route}${query}`, { method }));
    return { status: response.status, body: await response.json() };
  };
  return { state, call };
}

test("assignees/getAll validates before the session and hides inaccessible tasks", async () => {
  let task = null;
  const { state, call } = harness("assignees/getAll", {
    "@/lib/prisma": { default: { task: { findFirst: async () => task } } },
    "@/utils/controllers/assignees/getAll": { default: async (...args) => ({ status: 200, json: args }) },
  });
  for (const query of ["", "?taskId=", "?taskId=0", "?taskId=x", "?taskId=1&taskId=2"]) {
    assert.equal((await call("GET", { query })).status, 400);
  }
  assert.equal((await call("GET", { query: "?taskId=5" })).status, 401);
  state.session = { userId: 7 };
  assert.equal((await call("GET", { query: "?taskId=5" })).status, 404);
  task = { id: 5 };
  assert.deepEqual((await call("GET", { query: "?taskId=5" })).body, ["5", 7]);
  assert.deepEqual((await call("POST")).body, { message: "Method not allowed" });
});

test("getTeam requires a session before one teamId", async () => {
  const { state, call } = harness("teams/getTeam", {
    "@/lib/prisma": { default: {} },
    "@/utils/controllers/teams/hasTeamMembershipAccess": {},
  });
  assert.deepEqual((await call("GET")).body, { error: "Unauthorized", code: "SESSION_REQUIRED" });
  state.session = { userId: 7 };
  for (const query of ["", "?teamId=", "?teamId=a&teamId=b"]) {
    assert.deepEqual((await call("GET", { query })).body, { message: "teamId required" });
  }
});
