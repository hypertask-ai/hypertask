const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const { loadRouteWrapper } = require("./helpers/mcp-route-wrapper.cjs");
const { access, enforcedScope } = require("./helpers/agent-board-scope.cjs");

const FLAG = "htpr-10874-atomic-board-delete";
const NOT_FOUND_FLAG = "htpr-10897-board-delete-404";
const BOARD = 15;
const ADMIN = 6;
const OUTSIDER = 7;
const MISSING_BOARD = 999999999;

function harness({ enabled = true, notFoundEnabled = true, boardStatus = "Normal", failOn = null } = {}) {
  let live = {
    project: [{ id: BOARD, teamId: "team-1", ownerId: ADMIN, status: boardStatus }],
    favorites: [{ id: 1, projectId: BOARD }, { id: 2, projectId: 99 }],
    task: [{ id: 1, projectId: BOARD, status: "Normal" }, { id: 2, projectId: 99, status: "Normal" }],
    notification: [{ id: 1, projectId: BOARD, status: "Normal" }],
    member: [{ id: 1, projectId: BOARD }, { id: 2, projectId: BOARD }, { id: 3, projectId: 99 }],
  };
  const matches = (row, where) => Object.entries(where).every(([field, want]) => {
    if (field === "OR" && Array.isArray(want)) return want.some((branch) => matches(row, branch));
    if (field === "members") return false;
    if (want && typeof want === "object") {
      if ("not" in want) return row[field] !== want.not;
      if ("in" in want) return want.in.includes(row[field]);
      return true;
    }
    return row[field] === want;
  });
  const table = (name) => {
    const find = (where) => live[name].filter((row) => matches(row, where));
    const write = (apply) => async (args) => {
      if (failOn === name) throw new Error(`${name} write failed`);
      const rows = find(args.where);
      apply(rows, args);
      return { count: rows.length };
    };
    const assign = write((rows, { data }) => rows.forEach((row) => Object.assign(row, data)));
    return {
      findFirst: async ({ where }) => structuredClone(find(where)[0] ?? null),
      findMany: async ({ where }) => structuredClone(find(where)),
      update: assign,
      updateMany: assign,
      deleteMany: write((rows) => { live[name] = live[name].filter((row) => !rows.includes(row)); }),
    };
  };
  const client = Object.fromEntries(Object.keys(live).map((name) => [name, table(name)]));
  client.$transaction = async (run) => {
    const snapshot = structuredClone(live);
    try {
      return await run(client);
    } catch (error) {
      live = snapshot;
      throw error;
    }
  };
  const { default: deleteProject } = loadModule("src/utils/controllers/projects/delete.ts", {
    "@/lib/subscription": { stripe: {} },
    "@/lib/prisma": { __esModule: true, default: client },
    "@/lib/flags": {
      HTPR_10874_ATOMIC_BOARD_DELETE_FLAG: FLAG,
      HTPR_10897_BOARD_DELETE_404_FLAG: NOT_FOUND_FLAG,
      isFeatureEnabled: (...args) => stubFlags({
        "htpr-10874-atomic-board-delete": enabled,
        "htpr-10897-board-delete-404": notFoundEnabled,
      }).isFeatureEnabled(...args),
    },
    "./getFirst": { __esModule: true, default: async () => ({ status: 200, json: { id: 99 } }) },
    "./isProjectAdmin": { __esModule: true, default: async (userId) => userId === ADMIN },
  }, { globals: { console: { log() {}, error() {} } } });
  return { deleteProject, state: () => structuredClone(live) };
}

function assertBoardDeleted(state) {
  assert.equal(state.project[0].status, "Deleted");
  assert.deepEqual(state.favorites.map(({ id }) => id), [2]);
  assert.deepEqual(state.task.map(({ status }) => status), ["Deleted", "Normal"]);
  assert.deepEqual(state.notification.map(({ status }) => status), ["Deleted"]);
  assert.deepEqual(state.member.map(({ id }) => id), [3]);
}

for (const failOn of ["favorites", "task", "notification", "member"]) {
  test(`a failed ${failOn} write leaves the whole board untouched`, async () => {
    const board = harness({ failOn });
    const before = board.state();
    const response = await board.deleteProject(BOARD, ADMIN);
    assert.deepEqual(response, { status: 500, json: { error: "Failed to delete board" } });
    assert.deepEqual(board.state(), before);
  });
}

for (const boardStatus of ["Normal", "Archive"]) {
  test(`an admin deletes a board with status ${boardStatus}`, async () => {
    const board = harness({ boardStatus });
    const response = await board.deleteProject(BOARD, ADMIN);
    assert.deepEqual(response, { status: 200, json: { message: "Success", firstProject: { id: 99 } } });
    assertBoardDeleted(board.state());
  });

  test(`a non-admin gets 403 for a board with status ${boardStatus}`, async () => {
    const board = harness({ boardStatus });
    const before = board.state();
    const response = await board.deleteProject(BOARD, OUTSIDER);
    assert.equal(response.status, 403);
    assert.deepEqual(board.state(), before);
  });
}

async function deleteThroughMcp(board, projectId, userId = ADMIN) {
  const stubs = {
    "@/lib/auth/agentScope": enforcedScope,
    "@/lib/aiFeedback/automatic": { queueRestFailure: () => {} },
    "@/lib/mcp/auth": {
      checkMcpRateLimit: async () => null,
      validateMcpAuth: async () => ({ user: { id: userId }, agentId: null, teamScope: null }),
    },
    "@/lib/mcp/tasks/agentMutationLeaseAdoption": {},
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false },
    "@/lib/prisma": { __esModule: true, default: {} },
    "@/utils/controllers/projects/boardQuota": { isDeletedBoardError: () => false },
    "@/utils/controllers/projects/getAllIncludes": access,
    "@/utils/controllers/projects/delete": { __esModule: true, default: board.deleteProject },
  };
  const { POST } = loadModule("src/lib/mcp/operations/projects/archive/operation.ts", {
    ...stubs,
    "@/lib/mcp/routeWrapper": loadRouteWrapper(stubs),
  });
  return POST(new NextRequest("https://app.hypertask.ai/api/mcp/projects/archive", {
    method: "POST",
    body: JSON.stringify({ project_id: projectId, status: "Deleted" }),
  }));
}

async function assertProblem(response, status, code) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("Content-Type"), "application/problem+json");
  const body = await response.json();
  assert.equal(body.status, status);
  assert.equal(body.code, code);
}

for (const enabled of [true, false]) {
  const flagState = enabled ? "On" : "Off";

  test(`flag ${flagState}: deleting a board that never existed answers 404 not_found`, async () => {
    const board = harness({ enabled });
    const before = board.state();
    await assertProblem(await deleteThroughMcp(board, MISSING_BOARD), 404, "not_found");
    assert.deepEqual(board.state(), before);
  });

  test(`flag ${flagState}: deleting an already deleted board answers 404 not_found`, async () => {
    const board = harness({ enabled, boardStatus: "Deleted" });
    const before = board.state();
    await assertProblem(await deleteThroughMcp(board, BOARD), 404, "not_found");
    assert.deepEqual(board.state(), before);
  });

  test(`flag ${flagState}: an invalid or absent board id answers 400`, async () => {
    const board = harness({ enabled });
    await assertProblem(await deleteThroughMcp(board, "abc"), 400, "bad_request");
    assert.equal((await board.deleteProject(undefined, ADMIN)).status, 400);
  });
}

test("deleting an existing board as a non-admin through MCP answers 403", async () => {
  const board = harness();
  const before = board.state();
  await assertProblem(await deleteThroughMcp(board, BOARD, OUTSIDER), 403, "forbidden");
  assert.deepEqual(board.state(), before);
});

test("404 flag Off keeps the earlier 400 answer for missing boards", async () => {
  const board = harness({ enabled: false, notFoundEnabled: false });
  assert.equal((await board.deleteProject(MISSING_BOARD, ADMIN)).status, 400);
});

test("flag Off keeps the earlier access and archive answers and still deletes", async () => {
  assert.equal((await harness({ enabled: false }).deleteProject(BOARD, OUTSIDER)).status, 401);
  assert.equal((await harness({ enabled: false, boardStatus: "Archive" }).deleteProject(BOARD, ADMIN)).status, 400);
  const board = harness({ enabled: false });
  assert.equal((await board.deleteProject(BOARD, ADMIN)).status, 200);
  assertBoardDeleted(board.state());
});
