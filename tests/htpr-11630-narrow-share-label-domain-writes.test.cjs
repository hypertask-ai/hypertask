const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");

const session = { getSessionUser: async () => ({ userId: 42 }) };

function createResponse() {
  return {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function recordUpdates() {
  const updates = [];
  return { updates, update: async (args) => { updates.push(args); return { id: "row-1" }; } };
}

test("changing a share type returns only the updated link id from the database", async () => {
  const { updates, update } = recordUpdates();
  const { default: handler } = loadModule("src/pages/api/share/createShareLink.ts", {
    "@prisma/client": {},
    "@/lib/agents/publicAgent": {},
    "@/lib/auth/getSessionUser": session,
    "@/utils/controllers/projects/getAllIncludes": { taskWriteAccessWhere: (userId) => ({ ownerId: userId }) },
    "@/lib/prisma": { default: { taskSharing: { findFirst: async () => ({ id: "share-1" }), update } } },
  });
  const response = createResponse();

  await handler({ method: "PUT", headers: {}, body: { shareId: "share-1", newType: "Private" } }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { message: "Task share link updated" });
  assert.deepEqual(updates, [
    { where: { id: "share-1" }, data: { shareType: "Private" }, select: { id: true } },
  ]);
});

test("saving allowed domains returns only the updated team id from the database", async () => {
  const { updates, update } = recordUpdates();
  const handler = callAppRoute(loadModule("src/app/api/teams/updateAllowedDomains/route.ts", {
    "@/lib/auth/getSessionUser": session,
    "@/lib/prisma": { default: { team: {
      findUnique: async () => ({ id: "team-1", googleAccount: { userId: 42 } }),
      update,
    } } },
  }));
  const response = createResponse();

  await handler({ method: "POST", headers: {}, body: { teamId: "team-1", domains: ["@Example.com"] } }, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { message: "success" });
  assert.deepEqual(updates, [
    { where: { id: "team-1" }, data: { allowedEmailDomains: ["example.com"] }, select: { id: true } },
  ]);
});
