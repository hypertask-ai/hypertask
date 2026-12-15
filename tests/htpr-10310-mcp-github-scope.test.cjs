const test = require("node:test");
const assert = require("node:assert/strict");
const nextServer = require("next/server");
const { loadModule: load } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const OWNER = 10;
const boards = {
  1: { teamId: "team-a", agents: ["agent-board-1"] },
  2: { teamId: "team-b", agents: [] },
};
const world = {};

class BoardGithubSettingsError extends Error {
  constructor(status, error) {
    super(error);
    this.status = status;
    this.error = error;
  }
}

async function validateProjectAccess(projectId, userId, agentId, teamScope) {
  const board = boards[projectId];
  if (!board) return { project: null, error: { status: 404, message: `Project with ID ${projectId} not found` } };
  const ownerMatches = userId === OWNER;
  const teamMatches = !teamScope || teamScope.teamId === board.teamId;
  const agentMatches = !agentId || board.agents.includes(agentId);
  if (!ownerMatches || !teamMatches || !agentMatches) {
    return { project: null, error: { status: 403, message: "User does not have permission to create tasks in this project" } };
  }
  return { project: { id: projectId, teamId: board.teamId }, error: null };
}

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
  "@/lib/github/boardRepositories": {
    BoardGithubSettingsError,
    getBoardGithubSettings: async (userId, projectId) => {
      world.calls.push({ op: "get", userId, projectId });
      return { projectId, version: "v1", connected: [] };
    },
    saveBoardGithubRepositories: async (userId, projectId, body) => {
      world.calls.push({ op: "save", userId, projectId, body });
      return { projectId, version: "v2", connected: body.repositoryIds };
    },
  },
});

const props = (projectId) => ({ params: Promise.resolve({ projectId: String(projectId) }) });
const selection = { repositoryIds: ["456"], version: "v1" };
const get = (projectId) => operation.GET({}, props(projectId));
const put = (projectId) => operation.PUT({ json: async () => selection }, props(projectId));

const teamAKey = { user: { id: OWNER }, agentId: null, teamScope: { teamId: "team-a", accessBinding: "binding-a" } };
const board1Agent = { user: { id: OWNER }, agentId: "agent-board-1", teamScope: null };
const owner = { user: { id: OWNER }, agentId: null, teamScope: null };

test.beforeEach(() => {
  world.calls = [];
  world.ctx = owner;
});

async function assertRefused(response) {
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.equal(body.success, false);
  assert.equal(world.calls.length, 0);
}

test("a key pinned to Team A cannot read GitHub settings on a Team B board", async () => {
  world.ctx = teamAKey;
  await assertRefused(await get(2));
});

test("a key pinned to Team A cannot change GitHub repositories on a Team B board", async () => {
  world.ctx = teamAKey;
  await assertRefused(await put(2));
});

test("an agent scoped to Board 1 cannot read GitHub settings on Board 2", async () => {
  world.ctx = board1Agent;
  await assertRefused(await get(2));
});

test("an agent scoped to Board 1 cannot change GitHub repositories on Board 2", async () => {
  world.ctx = board1Agent;
  await assertRefused(await put(2));
});

test("a missing board answers not found without reaching GitHub settings", async () => {
  const response = await get(99);
  assert.equal(response.status, 404);
  assert.equal(world.calls.length, 0);
});

for (const [label, ctx] of [["the board owner", owner], ["a key pinned to Team A", teamAKey], ["an agent scoped to Board 1", board1Agent]]) {
  test(`${label} still reads and saves GitHub repositories on Board 1`, async () => {
    world.ctx = ctx;
    const read = await get(1);
    assert.equal(read.status, 200);
    assert.deepEqual(await read.json(), { success: true, projectId: 1, version: "v1", connected: [] });

    const saved = await put(1);
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { success: true, projectId: 1, version: "v2", connected: ["456"] });
    assert.deepEqual(world.calls, [
      { op: "get", userId: OWNER, projectId: 1 },
      { op: "save", userId: OWNER, projectId: 1, body: selection },
    ]);
  });
}
