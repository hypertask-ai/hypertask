const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

function harness(session, follower = null) {
  const calls = { created: [], logged: [], deleted: [] };
  const stubs = {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => session },
    "@/lib/auth/desktopCliTokenUser": { logDesktopCliAuthorization: (...args) => calls.logged.push(args) },
    "@/lib/flags": stubFlags({ "htpr-11131-follower-label-intent": false }),
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/utils/controllers/followers/createFollowerService": {
      createFollowerService: async (input) => { calls.created.push(input); return { status: input.taskId ? 200 : 400, body: { ok: true } }; },
    },
    "@/utils/controllers/tasks/assertTaskAccess": { userCanAccessTaskContent: async () => false },
    "@/lib/prisma": { default: { follower: {
      findUnique: async () => follower,
      delete: async ({ where }) => { calls.deleted.push(where.id); return follower; },
    } } },
  };
  const call = async (name, body, method = "POST") => {
    const url = `https://example.invalid/api/follower/${name}`;
    const response = await loadModule(`src/app/api/follower/${name}/route.ts`, stubs)[method](new Request(url, { method, body }));
    return [response.status, await response.json()];
  };
  return { call, calls };
}

test("createFollower uses the signed-in user and logs the final status", async () => {
  const session = { userId: 7, source: "cli-bearer" };
  const { call, calls } = harness(session);
  assert.deepEqual(await call("createFollower", '{"userId":99,"taskId":5,"mentionById":7}'), [200, { ok: true }]);
  assert.equal(calls.created[0].userId, 7);
  assert.equal(calls.created[0].taskId, 5);
  assert.deepEqual(calls.logged, [[session, "shared-session", 200, { url: "/api/follower/createFollower", method: "POST" }]]);
  assert.equal((await call("createFollower", "{"))[0], 400);
  assert.deepEqual(await call("createFollower", undefined, "GET"), [405, { message: "Method not allowed" }]);
  assert.deepEqual(await harness(null).call("createFollower", "{}"), [401, { error: "Unauthorized", code: "SESSION_REQUIRED" }]);
});

test("unFollowTask deletes only a follower row the caller may touch", async () => {
  const own = harness({ userId: 7 }, { id: 3, userId: 7, taskId: 5 });
  assert.equal((await own.call("unFollowTask", '{"id":3}'))[0], 200);
  assert.deepEqual(own.calls.deleted, [3]);
  assert.deepEqual(await own.call("unFollowTask", "{}"), [400, { message: "Missing required information" }]);
  const other = harness({ userId: 8 }, { id: 3, userId: 7, taskId: 5 });
  assert.deepEqual(await other.call("unFollowTask", '{"id":3}'), [403, { message: "Forbidden" }]);
  assert.deepEqual(other.calls.deleted, []);
  assert.deepEqual(await harness({ userId: 7 }).call("unFollowTask", '{"id":3}'), [404, { message: "Follower not found" }]);
  assert.equal((await harness(null).call("unFollowTask", '{"id":3}'))[0], 401);
});
