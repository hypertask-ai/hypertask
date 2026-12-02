const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

const TARGET_BOARD = 15;
const SOURCE_TASK = { id: 150, projectId: 9 };

class NextResponse {
  static json(body, init) {
    return new Response(JSON.stringify(body), {
      status: init?.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }
}

function loadMove({ taskStatus, agentId = "agent-a" }) {
  const calls = { moved: [] };
  const route = load("src/lib/mcp/operations/tasks/move/operation.ts", {
    "next/server": { NextResponse, NextRequest: class {} },
    "@/lib/planLimits": {
      isPlanLimitReachedError: () => false,
      planLimitResponse: () => ({ status: 402, body: { success: false } }),
    },
    "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
    "@/lib/mcp/tasks/resolveTask": { taskIdentifierErrorResponse: () => null },
    "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
    "@/lib/mcp/routeWrapper": {
      wrapMcpRoute: (fn) => fn,
      validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId, teamScope: null }),
      checkMcpRouteRateLimit: async () => null,
      mcpRouteUnauthorizedResponse: async () => Response.json({ success: false }, { status: 401 }),
      withMcpRouteMutationLease: async (_db, _actor, run) => run(),
    },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null },
    "@/lib/prisma": {
      default: {
        task: {
          findFirst: async ({ select } = {}) => (select?.status ? { status: taskStatus } : SOURCE_TASK),
          findUnique: async () => ({ id: SOURCE_TASK.id, projectId: TARGET_BOARD, title: "On the target board" }),
        },
        user: {
          findUnique: async () => ({ id: 6, email: "owner@example.invalid", displayName: "Owner", photoURL: null }),
        },
        project: { findFirst: async () => null },
        member: { findFirst: async () => ({ id: 1 }) },
      },
    },
    "@/lib/mcp/tasks/mappers": {
      mapTaskToDetail: (task) => ({ id: task.id, projectId: task.projectId, title: task.title }),
      taskDetailInclude: () => ({}),
    },
    "@/utils/controllers/tasks/moveToDifferentBoard": {
      moveTaskToDifferentBoard: async (params) => {
        calls.moved.push({ taskId: params.taskId, targetProjectId: params.targetProjectId, expectedStatus: params.expectedStatus });
        return { success: true, task: { id: params.taskId, projectId: params.targetProjectId } };
      },
    },
    "@/utils/controllers/projects/getAllIncludes": {
      getProjectWhere: () => ({}),
      projectContentAccessWhere: () => ({}),
    },
    "@/lib/mcp/tasks/services": {
      validateProjectAccess: async () => ({ project: { id: TARGET_BOARD }, error: null }),
      getSectionForTask: async () => ({ section: { id: 5 }, error: null }),
    },
    "@/lib/realtime/server": { broadcastBoardChange: () => {} },
    "@/utils/controllers/agents/boardMembers": { getAccessibleAgentBoard: async () => null },
    "@/lib/flags": { isFeatureEnabled: async () => false },
  });
  return { POST: route.POST, calls };
}

async function move(options) {
  const { POST, calls } = loadMove(options);
  const response = await POST({
    json: async () => ({ task_id: SOURCE_TASK.id, target_project_id: TARGET_BOARD }),
    headers: { get: () => null },
    url: "https://app.hypertask.ai/api/mcp/tasks/move",
    method: "POST",
  });
  return { status: response.status, body: await response.json(), calls };
}

test("an agent moving an archived task to another board is told the task is archived", async () => {
  const { status, body, calls } = await move({ taskStatus: "Archive" });
  assert.equal(status, 409);
  assert.equal(body.success, false);
  assert.equal(body.code, "task_archived");
  assert.equal(body.error, "Archived tasks cannot move to another board. Unarchive them first.");
  assert.doesNotMatch(JSON.stringify(body), /lease/i);
  assert.deepEqual(calls.moved, []);
});

test("a person token moving an archived task gets the same archived refusal", async () => {
  const { status, body, calls } = await move({ taskStatus: "Archive", agentId: null });
  assert.equal(status, 409);
  assert.equal(body.code, "task_archived");
  assert.deepEqual(calls.moved, []);
});

test("still allowed: an active task moves, and the move refuses a status change since the check", async () => {
  const { status, body, calls } = await move({ taskStatus: "Normal" });
  assert.equal(status, 200);
  assert.equal(body.success, true);
  assert.equal(body.message, "Task moved successfully");
  assert.deepEqual(calls.moved, [{ taskId: SOURCE_TASK.id, targetProjectId: TARGET_BOARD, expectedStatus: "Normal" }]);
});
