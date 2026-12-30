const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { load } = require("./task-route-loader.cjs");

const TARGET_BOARD = 15;
const SOURCE_TASK = { id: 150, projectId: 9, status: "Normal" };
const ACCESS_ERROR = { status: 403, message: "No access to the target board" };
const SECTION_ERROR = { status: 404, message: "Section 77 not found" };
const rejecting = (message) => () => { throw new Error(message); };

class NextResponse {
  static json(body, init) {
    return Response.json(body, { status: init?.status ?? 200 });
  }
}

function harness(overrides = {}) {
  const started = [], moved = [];
  let gate;
  const results = {
    access: () => ({ project: { id: TARGET_BOARD }, error: null }),
    section: () => ({ section: { id: 5 }, error: null }),
    user: () => ({ id: 6, email: "owner@example.invalid", displayName: "Owner", photoURL: null }),
    ...overrides,
  };
  const read = (name) => async () => {
    started.push(name);
    await gate;
    return results[name]();
  };
  const { POST } = load("src/lib/mcp/operations/tasks/move/operation.ts", {
    "next/server": { NextResponse, NextRequest: class {} },
    "@/lib/mcp/idempotency/idempotentResponse": { withIdempotentResponse: async (_options, run) => run(() => {}) },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/tasks/resolveTask": { taskIdentifierErrorResponse: () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (fn) => fn,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
      mcpRouteUnauthorizedResponse: async () => Response.json({ success: false }, { status: 401 }),
      withMcpRouteMutationLease: async (_db, _actor, run) => run(),
    },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null },
    "@/lib/prisma": {
      default: {
        task: {
          findFirst: async () => SOURCE_TASK,
          findUnique: async () => ({ id: SOURCE_TASK.id, projectId: TARGET_BOARD }),
        },
        user: { findUnique: read("user") },
      },
    },
    "@/lib/mcp/tasks/mappers": { mapTaskToDetail: (task) => task, taskDetailInclude: () => ({}) },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_userId, tasks) => tasks },
    "@/utils/controllers/tasks/moveToDifferentBoard": {
      moveTaskToDifferentBoard: async (params) => {
        moved.push(params);
        return { success: true, task: { id: params.taskId, projectId: params.targetProjectId } };
      },
    },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: read("access"),
      getSectionForTask: read("section"),
    },
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/controllers/agents/boardMembers": { getAccessibleAgentBoard: async () => null },
  });
  return {
    started,
    moved,
    hold() {
      let release;
      gate = new Promise((resolve) => { release = resolve; });
      return release;
    },
    async move() {
      const response = await POST({
        json: async () => ({ task_id: SOURCE_TASK.id, target_project_id: TARGET_BOARD }),
        headers: { get: () => null },
        url: "https://app.hypertask.ai/api/mcp/tasks/move",
        method: "POST",
      });
      return { status: response.status, body: await response.json() };
    },
  };
}

test("target access, section and user reads all start before any settles", async () => {
  const h = harness();
  const release = h.hold();
  const pending = h.move();
  await nextTurn();
  const startedWhileHeld = [...h.started].sort();
  const movedWhileHeld = h.moved.length;
  release();
  const { status, body } = await pending;
  assert.deepEqual(startedWhileHeld, ["access", "section", "user"]);
  assert.equal(movedWhileHeld, 0);
  assert.equal(status, 200);
  assert.deepEqual(body.task, { id: SOURCE_TASK.id, projectId: TARGET_BOARD });
  assert.equal(h.moved.length, 1);
  assert.equal(h.moved[0].targetSectionId, 5);
  assert.equal(h.moved[0].currentUser.id, 6);
});

for (const [label, overrides, status, error] of [
  [
    "a target access refusal beats rejected section and user reads",
    { access: () => ({ project: null, error: ACCESS_ERROR }), section: rejecting("section"), user: rejecting("user") },
    403, ACCESS_ERROR.message,
  ],
  [
    "a target access refusal beats a section refusal and a missing user",
    { access: () => ({ project: null, error: ACCESS_ERROR }), section: () => ({ section: null, error: SECTION_ERROR }), user: () => null },
    403, ACCESS_ERROR.message,
  ],
  [
    "a section refusal beats a rejected user read",
    { section: () => ({ section: null, error: SECTION_ERROR }), user: rejecting("user") },
    404, SECTION_ERROR.message,
  ],
  [
    "a section refusal beats a missing user",
    { section: () => ({ section: null, error: SECTION_ERROR }), user: () => null },
    404, SECTION_ERROR.message,
  ],
  ["a missing user is not found", { user: () => null }, 404, "User not found"],
]) {
  test(`${label} and nothing moves`, async () => {
    const h = harness(overrides);
    const result = await h.move();
    assert.equal(result.status, status);
    assert.deepEqual(result.body, { success: false, error });
    assert.deepEqual(h.moved, []);
  });
}
