const test = require("node:test");
const assert = require("node:assert/strict");
const nextServer = require("next/server");
const { loadModule: load } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const OWNER = 10;
const boards = {
  1: { teamId: "team-a", agents: ["agent-board-1"], humanMember: false },
  2: { teamId: "team-b", agents: [], humanMember: false },
};
const world = {};

function matches(row, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some((clause) => matches(row, clause));
    if (value !== null && typeof value === "object") {
      if ("not" in value && row[key] === value.not) return false;
      if ("in" in value && !value.in.includes(row[key])) return false;
      if ("notIn" in value && value.notIn.includes(row[key])) return false;
      return true;
    }
    return row[key] === value;
  });
}

const prisma = {
  project: {
    findUnique: async ({ where }) => boards[where.id] ? { id: where.id, status: "Normal" } : null,
  },
  githubInstallation: {
    findMany: async ({ where }) => world.installations.filter((row) => matches(row, where)),
  },
  boardGithubRepository: {
    findMany: async ({ where }) => world.rows.filter((row) => matches(row, where)).map((row) => ({ ...row })),
    updateMany: async ({ where, data }) => {
      const rows = world.rows.filter((row) => matches(row, where));
      rows.forEach((row) => Object.assign(row, data));
      return { count: rows.length };
    },
    create: async ({ data }) => {
      const row = {
        id: `row-${world.rows.length + 1}`,
        activatedAt: new Date("2026-10-22T00:00:00Z"),
        revokedAt: null,
        ...data,
      };
      world.rows.push(row);
      return row;
    },
  },
  $transaction: async (fn) => fn(prisma),
};

async function findBoardGithubAdmin(userId, projectId) {
  world.authorityCalls.push({ userId, projectId });
  const board = boards[projectId];
  if (!board || userId !== OWNER) return null;
  return { projectId, teamId: board.teamId };
}

async function validateProjectAccess(projectId, userId, agentId, teamScope) {
  world.accessCalls.push({ projectId, userId, agentId, teamScope });
  const board = boards[projectId];
  if (!board) return { project: null, error: { status: 404, message: `Project with ID ${projectId} not found` } };
  if (agentId) {
    if (!board.agents.includes(agentId)) {
      return { project: null, error: { status: 403, message: "User does not have permission to create tasks in this project" } };
    }
    return { project: { id: projectId, teamId: board.teamId }, error: null };
  }
  if (!board.humanMember || (teamScope && teamScope.teamId !== board.teamId)) {
    return { project: null, error: { status: 403, message: "User does not have permission to create tasks in this project" } };
  }
  return { project: { id: projectId, teamId: board.teamId }, error: null };
}

const boardRepositories = load("src/lib/github/boardRepositories.ts", {
  "@/lib/prisma": prisma,
  "./appApi": {
    listInstallationRepositories: async (installationId) => world.repositories[installationId] ?? [],
  },
  "./installAuthority": { findBoardGithubAdmin },
});

const operation = load("src/lib/mcp/operations/projects/[projectId]/github/operation.ts", {
  "next/server": nextServer,
  "@/lib/mcp/routeWrapper": {
    wrapMcpRoute: (handler) => handler,
    checkMcpRouteRateLimit: async () => null,
    validateMcpRouteAuth: async () => world.ctx,
  },
  "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
  "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
  "@/lib/mcp/tasks/services": { validateProjectAccess },
  "@/lib/flags": stubFlags({ "htpr-7515-connect-github-per-board": true }),
  "@/lib/flags/definitions/htpr-7515-connect-github-per-board": {
    HTPR_7515_CONNECT_GITHUB_PER_BOARD_FLAG: "htpr-7515-connect-github-per-board",
  },
  "@/lib/github/boardRepositories": boardRepositories,
});

const props = (projectId) => ({ params: Promise.resolve({ projectId: String(projectId) }) });
const selection = { repositoryIds: ["456"], version: "v1" };
const get = (projectId) => operation.GET({}, props(projectId));
const put = (projectId, body = selection) => operation.PUT({ json: async () => body }, props(projectId));

const teamAKey = { user: { id: OWNER }, agentId: null, teamScope: { teamId: "team-a", accessBinding: "binding-a" } };
const board1Agent = { user: { id: OWNER }, agentId: "agent-board-1", teamScope: null };
const owner = { user: { id: OWNER }, agentId: null, teamScope: null };

test.beforeEach(() => {
  world.ctx = owner;
  world.rows = [];
  world.installations = [{
    id: "123",
    accountId: "321",
    accountLogin: "acme",
    accountType: "Organization",
    teamId: "team-a",
    installedByUserId: OWNER,
    revokedAt: null,
  }];
  world.repositories = {
    "123": [{ id: "456", fullName: "acme/api", isPrivate: true, isFork: false }],
  };
  world.accessCalls = [];
  world.authorityCalls = [];
});

async function assertRefused(response, error) {
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.equal(body.success, false);
  assert.equal(body.error, error);
}

test("a key pinned to Team A cannot read GitHub settings on a Team B board", async () => {
  world.ctx = teamAKey;
  await assertRefused(await get(2), "board_access_denied");
});

test("a key pinned to Team A cannot change GitHub repositories on a Team B board", async () => {
  world.ctx = teamAKey;
  await assertRefused(await put(2), "board_access_denied");
});

test("an agent scoped to Board 1 cannot read GitHub settings on Board 2", async () => {
  world.ctx = board1Agent;
  await assertRefused(await get(2), "User does not have permission to create tasks in this project");
  assert.equal(world.authorityCalls.length, 0);
});

test("an agent scoped to Board 1 cannot change GitHub repositories on Board 2", async () => {
  world.ctx = board1Agent;
  await assertRefused(await put(2), "User does not have permission to create tasks in this project");
  assert.equal(world.authorityCalls.length, 0);
});

test("a missing board answers not found", async () => {
  const response = await get(99);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { success: false, error: "not_found" });
});

for (const [label, ctx] of [
  ["the unscoped team owner", owner],
  ["a Team A management key", teamAKey],
  ["the Board 1 agent", board1Agent],
]) {
  test(`${label} still reads and saves GitHub repositories on a Team A board without individual membership`, async () => {
    world.ctx = ctx;
    const read = await get(1);
    assert.equal(read.status, 200);
    const readBody = await read.json();
    assert.equal(readBody.success, true);
    assert.equal(readBody.projectId, 1);
    assert.deepEqual(readBody.available.map((repository) => repository.repositoryId), ["456"]);

    const saved = await put(1, { repositoryIds: ["456"], version: readBody.version });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.success, true);
    assert.deepEqual(savedBody.connected, [{
      repositoryId: "456",
      fullName: "acme/api",
      provenance: "installed",
      installationId: "123",
      isPrivate: true,
    }]);
  });
}
