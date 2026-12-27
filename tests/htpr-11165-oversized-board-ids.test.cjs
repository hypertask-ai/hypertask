const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");

const INT4_MAX = 2147483647;
const OVERSIZED = [99999999999999, INT4_MAX + 1];
const context = { user: { id: 6 }, agentId: null, teamScope: null };

function database() {
  const boardIds = [];
  const lookUp = (id, result) => {
    boardIds.push(id);
    if (id > INT4_MAX) throw new Error("Unable to fit integer value into an INT4");
    return result;
  };
  const findProject = async ({ where }) => lookUp(where.id, {
    id: where.id, title: "Board", name: "Board", ownerId: 6, stalenessEnabled: false, section: [],
  });
  const prisma = {
    project: { findFirst: findProject, findUnique: findProject },
    section: { findMany: async () => [] },
    task: { findMany: async () => [], groupBy: async () => [] },
    notification: { groupBy: async () => [] },
    aiUsage: { groupBy: async () => [] },
  };
  return { boardIds, lookUp, prisma };
}

const sharedStubs = ({ prisma }) => ({
  "@/lib/prisma": { default: prisma },
  "@/lib/mcp/routeWrapper": {
    wrapMcpRoute: (handler) => handler,
    checkMcpRouteRateLimit: async () => null,
    validateMcpRouteAuth: async () => context,
  },
  "@/lib/mcp/auth": {
    checkMcpRateLimit: async () => null,
    validateMcpAuth: async () => context,
    createUnauthorizedResponse: () => Response.json({}, { status: 401 }),
    extractBearerToken: () => null,
    isManagementKeyToken: () => false,
  },
  "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
  "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}), projectContentAccessWhere: () => ({}) },
  "@/utils/controllers/notifications/inboxZero": {
    evaluateInboxZero: () => ({}),
    inboxZeroDoneNameFallback: () => false,
    loadDoneTitlesByProject: async () => new Map(),
  },
});

const endpoints = {
  "tasks/next": {
    file: "src/lib/mcp/operations/tasks/next/operation.ts",
    stubs: () => ({
      "@/lib/api/refusal": { refusalOf: () => null },
      "@/lib/mcp/tasks/takenWork": { hasOpenRecordedBlocker: () => false, takenWorkWhere: () => ({}) },
      "@/lib/mcp/tasks/otherAgentAssignee": { otherAgentAssigneeWhere: () => ({}) },
      "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, tasks) => tasks },
    }),
  },
  "pages/list": {
    file: "src/lib/mcp/operations/pages/list/operation.ts",
    stubs: ({ lookUp }) => ({
      "@/lib/mcp/operations/pages/helpers": { canAccessProject: async (id) => lookUp(id, true) },
      "@/lib/mcp/tasks/resolveTask": { taskIdentifierErrorResponse: () => null },
      "@/utils/controllers/pages/pageService": { listPages: async () => [] },
      "@/utils/controllers/pages/standalonePagesEnabled": { standalonePagesEnabled: async () => true },
    }),
  },
  "reports/list": {
    file: "src/lib/mcp/operations/reports/list/operation.ts",
    stubs: ({ lookUp }) => ({
      "@/utils/controllers/reports/reportService": {
        getReportUrl: () => "",
        listReports: async ({ projectId }) => lookUp(projectId, []),
      },
    }),
  },
  "reports/velocity": {
    file: "src/lib/mcp/operations/reports/velocity/operation.ts",
    stubs: ({ lookUp }) => ({
      "@/utils/controllers/reports/velocityReport": {
        loadVelocityReport: async ({ projectId }) => lookUp(projectId, { projectId, points: [] }),
      },
    }),
  },
  "inbox/composition": {
    file: "src/lib/mcp/operations/inbox/composition/operation.ts",
    stubs: () => ({
      "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} },
    }),
  },
  "ai/usage": {
    file: "src/app/api/mcp/ai/usage/route.ts",
    stubs: () => ({
      "@/lib/errors/reportError": { reportError: () => {} },
      "@/app/api/ai/_lib/aiErrorReport": { reportAiRequestError: async () => {} },
      "@/app/api/ai/_lib/byokKeys": { getTeamGatewayFunding: async () => null },
      "@/app/api/settings/ai-usage/gatewayUsage": {},
    }),
  },
  "agents/analytics": { file: "src/app/api/mcp/agents/analytics/route.ts", stubs: () => ({}) },
};

async function read(name, query) {
  const db = database();
  const { file, stubs } = endpoints[name];
  const { GET } = loadModule(file, { ...sharedStubs(db), ...stubs(db) });
  const response = await GET(new NextRequest(`https://app.hypertask.ai/api/mcp/${name}?${query}`));
  return { status: response.status, body: await response.json(), boardIds: db.boardIds };
}

for (const name of Object.keys(endpoints)) {
  for (const projectId of OVERSIZED) {
    test(`${name} rejects board id ${projectId} with 400 before any database read`, async () => {
      const { status, body, boardIds } = await read(name, `project_id=${projectId}`);
      assert.equal(status, 400, JSON.stringify(body));
      assert.equal(body.message ?? body.error, `project_id is too large; ids go up to ${INT4_MAX}`);
      assert.deepEqual(boardIds, []);
    });
  }

  for (const projectId of [15, INT4_MAX]) {
    test(`${name} still answers for board id ${projectId}`, async () => {
      const { status, body, boardIds } = await read(name, `project_id=${projectId}`);
      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual(boardIds, [projectId]);
    });
  }

  test(`${name} rejects a board id that is not a number`, async () => {
    const { status, boardIds } = await read(name, "project_id=15abc");
    assert.equal(status, 400);
    assert.deepEqual(boardIds, []);
  });

  test(`${name} rejects a missing board id`, async () => {
    const { status, boardIds } = await read(name, "");
    assert.equal(status, 400);
    assert.deepEqual(boardIds, []);
  });
}
