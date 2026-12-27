const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const ACCESS = { 7: new Set([1, 2]) };
const projectWhere = { getProjectWhere: (userId) => ({ acl: userId }) };

function reorderHarness() {
  const calls = { transaction: 0, created: null, aclQueries: [] };
  const prisma = {
    userSetting: { findUnique: async () => ({ id: 70 }) },
    project: {
      findMany: async ({ where }) => {
        calls.aclQueries.push(where);
        assert.equal(where.acl, 7, "the board check must use the session user's ACL");
        return where.id.in.filter((id) => ACCESS[7].has(id)).map((id) => ({ id }));
      },
    },
    favorites: {
      deleteMany: (args) => ({ op: "deleteMany", args }),
      createMany: (args) => { calls.created = args.data; return { op: "createMany", args }; },
    },
    $transaction: async () => { calls.transaction += 1; },
  };
  const { PUT: handler } = loadModule("src/app/api/favorites/reorderFavorites/route.ts", {
    "@/lib/prisma": prisma,
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/utils/controllers/projects/getAllIncludes": projectWhere,
  });
  return { handler, calls };
}

async function put(handler, favorites) {
  const response = await handler(new Request("https://example.invalid/api/favorites/reorderFavorites", {
    method: "PUT",
    body: JSON.stringify({ favorites }),
  }));
  return { statusCode: response.status, body: await response.json() };
}

test("reorder refuses a board the user cannot open and changes nothing", async () => {
  const { handler, calls } = reorderHarness();
  const res = await put(handler, [{ projectId: 1 }, { projectId: 999 }]);
  assert.equal(res.statusCode, 403);
  assert.equal(calls.transaction, 0);
  assert.equal(calls.created, null);
});

test("reorder saves boards the user can open, in order", async () => {
  const { handler, calls } = reorderHarness();
  const res = await put(handler, [{ projectId: 2 }, { projectId: 1 }, { projectId: 2 }]);
  assert.equal(res.statusCode, 200);
  assert.equal(calls.transaction, 1);
  assert.deepEqual(calls.created, [
    { userSettingId: 70, projectId: 2, index: 1 },
    { userSettingId: 70, projectId: 1, index: 2 },
  ]);
});

test("reorder ignores non-integer ids instead of querying with them", async () => {
  const { handler, calls } = reorderHarness();
  const res = await put(handler, [{ projectId: 1.5 }, { projectId: -3 }, { projectId: "1" }]);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.aclQueries[0].id.in, [1]);
});

test("an empty favorites list still clears without a board query", async () => {
  const { handler, calls } = reorderHarness();
  const res = await put(handler, []);
  assert.equal(res.statusCode, 200);
  assert.equal(calls.aclQueries.length, 0);
  assert.equal(calls.transaction, 1);
});

test("the favorites list only returns boards the user can still open", async () => {
  let where = null;
  const { getFavoritesForUser } = loadModule("src/utils/controllers/favorites/getAll.ts", {
    "@/lib/prisma": { favorites: { findMany: async (args) => { where = args.where; return []; } } },
    "@/lib/agents/publicAgent": { publicAgentSelect: { id: true } },
    "@/utils/controllers/projects/getAllIncludes": projectWhere,
  });
  await getFavoritesForUser(7);
  assert.deepEqual(where, { userSetting: { userId: 7 }, project: { acl: 7 } });
});

test("reorder rejects malformed bodies with 400 and skips malformed entries", async () => {
  const { handler, calls } = reorderHarness();
  const send = (body) => handler(new Request("https://example.invalid/api/favorites/reorderFavorites", { method: "PUT", body }));
  for (const body of ["{", "null", "[]", "{}", '{"favorites":"1"}', JSON.stringify({ favorites: Array(11).fill({ projectId: 1 }) })]) {
    assert.equal((await send(body)).status, 400, body);
  }
  assert.equal(calls.transaction, 0);
  assert.equal((await put(handler, [null, {}, 5, { projectId: 2 }])).statusCode, 200);
  assert.deepEqual(calls.created, [{ userSettingId: 70, projectId: 2, index: 1 }]);
});
