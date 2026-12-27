const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");

let signedIn = null;
const joins = [];

const handler = callAppRoute(loadModule("src/app/api/members/share/route.ts", {
  "@/lib/auth/getSessionUser": { getSessionUser: async () => signedIn },
  "@/utils/controllers/members/share": { default: async (userId, shareId) => {
    joins.push({ userId, shareId });
    return { status: 200, json: { allowShare: true } };
  } },
}));

function call(body) {
  return new Promise((resolve) => {
    const res = { status(code) { return { json: (json) => resolve({ code, json }) }; } };
    handler({ method: "POST", headers: {}, body }, res);
  });
}

test("HTPR-7178: share join without a login is refused and adds nobody", async () => {
  signedIn = null;
  joins.length = 0;
  assert.equal((await call({ userId: 234, shareId: "share-1" })).code, 401);
  assert.equal(joins.length, 0);
});

test("HTPR-7178: share join adds the signed-in user, ignoring a userId in the body", async () => {
  signedIn = { userId: 985 };
  joins.length = 0;
  assert.equal((await call({ userId: 234, shareId: "share-1" })).code, 200);
  assert.deepEqual(joins, [{ userId: 985, shareId: "share-1" }]);
  assert.equal((await call({ userId: 234 })).code, 400);
  assert.equal(joins.length, 1);
});
