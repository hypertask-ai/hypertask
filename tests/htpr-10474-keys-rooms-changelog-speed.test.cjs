const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

test("keys GET joins keys and overlaps team scope lookup", async () => {
  const started = [];
  let findManyArgs;
  let overlapped = false;
  const route = loadModule("src/app/api/mcp/admin/keys/route.ts", {
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (fn) => fn },
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      createUnauthorizedResponse: () => Response.json({}, { status: 401 }),
      MANAGEMENT_KEY_PREFIX: "htmk_",
      validateManagementOrSessionAuth: async () => ({ user: { id: 7 }, agentId: null }),
    },
    "@/lib/auth/betterAuth": { auth: { api: {} } },
    "@/lib/flags": {
      HTPR_6542_TEAM_SCOPED_MANAGEMENT_KEYS_FLAG: "htpr-6542-team-scoped-management-keys",
      ...stubFlags({ "htpr-6542-team-scoped-management-keys": true }),
    },
    "@/lib/mcp/managementPermissions": { parseManagementPermissions: (p) => p },
    "@/lib/mcp/managementKeyTeamScope": {
      TEAM_MANAGEMENT_KEY_PREFIX: "httk_",
      getManagementKeyTeam: async () => null,
      listManagementKeyTeams: async () => {
        started.push("teams");
        return [];
      },
    },
    "@/lib/prisma": {
      default: {
        betterAuthApiKey: {
          findMany: async (args) => {
            findManyArgs = args;
            started.push("keys");
            await Promise.resolve();
            overlapped = started.includes("teams");
            return [];
          },
        },
      },
    },
  });
  const response = await route.GET(new NextRequest("https://example.test/api/mcp/admin/keys"));
  assert.equal(response.status, 200);
  assert.equal(findManyArgs.relationLoadStrategy, "join");
  assert.equal(overlapped, true);
});

test("management key team lookups join team relations", async () => {
  const calls = [];
  const { listManagementKeyTeams, getManagementKeyTeam } = loadModule("src/lib/mcp/managementKeyTeamScope.ts", {
    "@/lib/prisma": {
      default: {
        team: {
          findMany: async (args) => {
            calls.push(args);
            return [];
          },
          findFirst: async (args) => {
            calls.push(args);
            return null;
          },
        },
      },
    },
  });
  assert.deepEqual(await listManagementKeyTeams(7), []);
  assert.equal(await getManagementKeyTeam(7, "team-1"), null);
  assert.equal(calls[0].relationLoadStrategy, "join");
  assert.equal(calls[1].relationLoadStrategy, "join");
});

test("pending room deliveries join message relations", async () => {
  let args;
  const route = loadModule("src/app/api/mcp/chat/rooms/pending/route.ts", {
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (fn) => fn,
      checkMcpRouteRateLimit: async () => null,
      validateMcpRouteAuth: async () => ({ user: { id: 7 }, agentId: "agent-1", teamScope: null }),
    },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/lib/prisma": {
      default: {
        agentRoomDelivery: {
          findMany: async (value) => {
            args = value;
            return [];
          },
        },
      },
    },
  });
  const response = await route.GET(new NextRequest("https://example.test/api/mcp/chat/rooms/pending"));
  assert.equal(response.status, 200);
  assert.equal(args.relationLoadStrategy, "join");
});

test("ai chat change log joins the team lookup", async () => {
  let teamArgs;
  const route = loadModule("src/app/api/teams/ai-chat-change-log/route.ts", {
    "@/lib/auth/serverUser": { getServerCookieUser: async () => ({ id: 7 }) },
    "@/lib/flags": stubFlags({ "htpr-9284-ai-chat-change-log": true }),
    "@/lib/prisma": {
      default: {
        team: {
          findUnique: async (args) => {
            teamArgs = args;
            return { id: "team-1", googleAccount: { userId: 7 } };
          },
        },
        logs: { findMany: async () => [] },
        user: { findMany: async () => [] },
      },
    },
    "@prisma/client": { LogType: { Team: "Team" }, Status: { Normal: "Normal" } },
  });
  const response = await route.GET(new NextRequest("https://example.test/api/teams/ai-chat-change-log?teamId=team-1"));
  assert.equal(response.status, 200);
  assert.equal(teamArgs.relationLoadStrategy, "join");
});
