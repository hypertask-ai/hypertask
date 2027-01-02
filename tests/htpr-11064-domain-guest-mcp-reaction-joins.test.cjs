const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { callAppRoute } = require("./helpers/app-route-pages.cjs");

function createResponse() {
  return {
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function loadUpdateAllowedDomains(ownerUserId) {
  const reads = [];
  const updates = [];
  const handler = callAppRoute(loadModule(
    "src/app/api/teams/updateAllowedDomains/route.ts",
    {
      "@/lib/auth/getSessionUser": {
        getSessionUser: async () => ({ userId: 7 }),
      },
      "@/lib/prisma": {
        default: {
          team: {
            findUnique: async (query) => {
              reads.push(query);
              return { id: "team-1", googleAccount: { userId: ownerUserId } };
            },
            update: async (query) => {
              updates.push(query);
            },
          },
        },
      },
    },
  ));
  return { handler, reads, updates };
}

const domainRequest = {
  method: "POST",
  headers: {},
  body: { teamId: "team-1", domains: ["@Example.com", "example.com"] },
};

test("updateAllowedDomains joins the owner account and saves the owner's domains", async () => {
  const { handler, reads, updates } = loadUpdateAllowedDomains(7);
  const response = createResponse();

  await handler(domainRequest, response);

  assert.equal(response.statusCode, 200);
  assert.deepEqual(reads, [
    {
      relationLoadStrategy: "join",
      where: { id: "team-1" },
      include: { googleAccount: true },
    },
  ]);
  assert.deepEqual(updates, [
    { where: { id: "team-1" }, data: { allowedEmailDomains: ["example.com"] }, select: { id: true } },
  ]);
});

test("updateAllowedDomains still refuses a caller who is not the owner", async () => {
  const { handler, updates } = loadUpdateAllowedDomains(8);
  const response = createResponse();

  await handler(domainRequest, response);

  assert.equal(response.statusCode, 403);
  assert.deepEqual(updates, []);
});

test("listOwnedConnections joins client and agent and keeps the latest authorization", async () => {
  const calls = [];
  const client = {
    client_name: "Claude",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  };
  const { listOwnedConnections } = loadModule("src/lib/mcp/connections.ts", {
    "@/lib/prisma": {
      default: {
        oAuthAuthorizationCode: {
          findMany: async (query) => {
            calls.push(query);
            return [
              {
                client_id: "client-1",
                client,
                createdAt: new Date("2026-03-01T00:00:00.000Z"),
                agent_id: "agent-1",
                agent: { displayName: "Helper" },
              },
              {
                client_id: "client-1",
                client,
                createdAt: new Date("2026-02-01T00:00:00.000Z"),
                agent_id: null,
                agent: null,
              },
            ];
          },
        },
      },
    },
  });

  assert.deepEqual(await listOwnedConnections(7), [
    {
      client_id: "client-1",
      client_name: "Claude",
      created_at: "2026-01-01T00:00:00.000Z",
      last_authorized: "2026-03-01T00:00:00.000Z",
      connected_via_agent: true,
      agent_display_name: "Helper",
    },
  ]);
  assert.deepEqual(calls, [
    {
      relationLoadStrategy: "join",
      where: { user_id: 7, used: true },
      include: {
        client: true,
        agent: { select: { displayName: true } },
      },
      orderBy: { createdAt: "desc" },
    },
  ]);
});
