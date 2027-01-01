const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { load } = require("./task-route-loader.cjs");

const TASK = { id: 42, projectId: 15, status: "Normal" };
const FIELD = { id: "field-1", name: "ICE", type: "Number" };
const rejecting = (message) => () => { throw new Error(message); };

class NextResponse {
  static json(body, init) {
    return Response.json(body, { status: init?.status ?? 200 });
  }
}

function recorder(results) {
  const started = [];
  let gate;
  return {
    started,
    read: (name) => async () => {
      started.push(name);
      await gate;
      return results[name]();
    },
    hold() {
      let release;
      gate = new Promise((resolve) => { release = resolve; });
      return release;
    },
  };
}

const sharedStubs = {
  "next/server": { NextResponse, NextRequest: class {} },
  "@/lib/mcp/agents/readRoleGuard": { requireAgentWriteRole: async () => null },
  "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: () => {} },
  "@/lib/mcp/routeWrapper": {
    wrapMcpRoute: (handler) => handler,
    checkMcpRouteRateLimit: async () => null,
    validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: null, teamScope: null }),
    withMcpRouteMutationLease: async (_db, _actor, run) => run(),
  },
  "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
};

async function send(POST, body) {
  const response = await POST({ json: async () => body });
  return { status: response.status, body: await response.json() };
}

function assignHarness(overrides = {}) {
  const reads = recorder({
    task: () => [TASK],
    user: () => ({ id: 6, email: "owner@example.invalid", displayName: "Owner", photoURL: null }),
    agent: () => ({ id: "agent-1" }),
    board: () => true,
    ...overrides,
  });
  const assigned = [];
  const { POST } = load("src/lib/mcp/operations/assignees/assign/operation.ts", {
    ...sharedStubs,
    "@/lib/mcp/tasks/resolveTask": { taskIdentifierErrorResponse: () => null },
    "@/lib/mcp/listParams": { findIdParamOutOfRange: () => null },
    "@/lib/mcp/agents": { getMcpSessionAgentSummary: async () => null, mcpVisibleAgentSelect: () => ({}) },
    "@/lib/mcp/tasks/mappers": { mapTaskAssignee: () => null },
    "@/lib/prisma": {
      default: {
        task: { findMany: reads.read("task") },
        user: { findUnique: reads.read("user") },
        agent: { findFirst: reads.read("agent") },
        assignees: { findMany: async () => [] },
      },
    },
    "@/utils/controllers/assignees/assign": {
      default: async (_user, userId, taskId, agentId) => {
        assigned.push({ userId, taskId, agentId });
        return { status: 200, json: { assignStatus: "Assigned", assignmentOutcome: "created" } };
      },
    },
    "@/utils/controllers/getMemberAndOwnerForBoard": { default: async () => [6] },
    "@/lib/realtime/server": { broadcastBoardChange: () => {}, broadcastTaskChange: () => {} },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: () => ({}) },
    "@/utils/controllers/agents/boardMembers": { isAgentOnBoard: reads.read("board") },
  });
  return { ...reads, assigned, assign: (target) => send(POST, { task_id: TASK.id, ...target }) };
}

for (const [label, target, expectedReads, expectedAssignment] of [
  ["agent", { agent_id: " agent-1 " }, ["agent", "task", "user"], { userId: 6, taskId: 42, agentId: "agent-1" }],
  ["person", { user_id: 6 }, ["task", "user"], { userId: 6, taskId: 42, agentId: undefined }],
]) {
  test(`${label} assignment starts ${expectedReads.join(", ")} reads before any settles`, async () => {
    const h = assignHarness();
    const release = h.hold();
    const pending = h.assign(target);
    await nextTurn();
    const startedWhileHeld = [...h.started].sort();
    const assignedWhileHeld = h.assigned.length;
    release();
    const { status } = await pending;
    assert.deepEqual(startedWhileHeld, expectedReads);
    assert.equal(assignedWhileHeld, 0);
    assert.equal(status, 200);
    assert.deepEqual(h.assigned, [expectedAssignment]);
  });
}

for (const [label, overrides, status, error] of [
  ["a missing task beats rejected user and agent reads", { task: () => [], user: rejecting("user"), agent: rejecting("agent") }, 404, "Task not found or access denied"],
  ["a missing task beats a missing user and agent", { task: () => [], user: () => null, agent: () => null }, 404, "Task not found or access denied"],
  ["a missing user beats a rejected agent read", { user: () => null, agent: rejecting("agent") }, 404, "User not found"],
  ["a missing user beats a hidden agent", { user: () => null, agent: () => null }, 404, "User not found"],
  ["a rejected agent read stays an internal error", { agent: rejecting("agent") }, 500, "Internal server error"],
  ["a hidden agent is not found", { agent: () => null }, 404, "Agent not found or not visible to you on this board"],
  ["an agent off the board is refused", { board: () => false }, 400, "Agent is not a member of this board. Add the agent to the board before assigning."],
]) {
  test(`${label} and nothing is assigned`, async () => {
    const h = assignHarness(overrides);
    const result = await h.assign({ agent_id: "agent-1" });
    assert.equal(result.status, status);
    assert.deepEqual(result.body, { success: false, error });
    assert.deepEqual(h.assigned, []);
  });
}

function fieldHarness(overrides = {}) {
  const reads = recorder({
    access: () => ({ project: { id: TASK.projectId }, error: null }),
    fieldById: () => FIELD,
    fieldByName: () => FIELD,
    ...overrides,
  });
  const created = [], saved = [];
  const { POST } = load("src/lib/mcp/operations/custom-fields/value/operation.ts", {
    ...sharedStubs,
    "@prisma/client": { CustomFieldType: { Number: "Number" } },
    "@/lib/prisma": { default: { task: { findUnique: async () => TASK } } },
    "@/lib/mcp/tasks/services": { validateProjectAccess: reads.read("access") },
    "@/utils/controllers/customFields": {
      CustomFieldValidationError: class extends Error {},
      getCustomFieldForProjectById: reads.read("fieldById"),
      getCustomFieldForProjectByName: reads.read("fieldByName"),
      createCustomField: async (projectId, name, type) => {
        created.push({ projectId, name, type });
        return { id: "field-new", name, type };
      },
      upsertCustomFieldValue: async (fieldId, taskId, value) => {
        saved.push({ fieldId, taskId, value });
        return { fieldId, taskId, value };
      },
    },
    "@/lib/mcp/registry/custom-fields": {
      customFieldValueSetOperation: { requestFields: { shape: { task_id: {}, field_id: {}, field_name: {}, value: {} } }, restRequest: { safeParse: (data) => ({ success: true, data }) } },
      describeCustomFieldIssue: () => ({}),
    },
  });
  return { ...reads, created, saved, set: (field) => send(POST, { task_id: TASK.id, value: 21, ...field }) };
}

for (const [read, field] of [["fieldById", { field_id: "field-1" }], ["fieldByName", { field_name: "ICE" }]]) {
  test(`access and ${read} reads start before either settles`, async () => {
    const h = fieldHarness();
    const release = h.hold();
    const pending = h.set(field);
    await nextTurn();
    const startedWhileHeld = [...h.started].sort();
    const savedWhileHeld = h.saved.length;
    release();
    const { status } = await pending;
    assert.deepEqual(startedWhileHeld, ["access", read]);
    assert.equal(savedWhileHeld, 0);
    assert.equal(status, 200);
    assert.deepEqual(h.created, []);
    assert.deepEqual(h.saved, [{ fieldId: "field-1", taskId: 42, value: "21" }]);
  });

  for (const [label, result] of [["missing", () => null], ["rejected", rejecting("field")]]) {
    for (const [refusal, expected] of [[403, 403], [404, 404], [500, 403]]) {
      test(`access refusal ${refusal} beats a ${label} ${read} read and writes nothing`, async () => {
        const h = fieldHarness({ access: () => ({ project: null, error: { status: refusal } }), [read]: result });
        const response = await h.set(field);
        assert.equal(response.status, expected);
        assert.deepEqual(response.body, { success: false, error: "Task not found or access denied" });
        assert.deepEqual(h.created, []);
        assert.deepEqual(h.saved, []);
      });
    }
  }
}

test("a missing field id is not found and creates nothing", async () => {
  const h = fieldHarness({ fieldById: () => null });
  const response = await h.set({ field_id: "field-1" });
  assert.equal(response.status, 404);
  assert.deepEqual(h.created, []);
  assert.deepEqual(h.saved, []);
});

test("a missing field name is created once after access passes", async () => {
  const h = fieldHarness({ fieldByName: () => null });
  const response = await h.set({ field_name: "ICE" });
  assert.equal(response.status, 200);
  assert.deepEqual(h.created, [{ projectId: 15, name: "ICE", type: "Number" }]);
  assert.deepEqual(h.saved, [{ fieldId: "field-new", taskId: 42, value: "21" }]);
});

for (const value of [null, ""]) {
  test(`clearing a missing field name with ${JSON.stringify(value)} creates nothing`, async () => {
    const h = fieldHarness({ fieldByName: () => null });
    const response = await h.set({ field_name: "ICE", value });
    assert.equal(response.status, 200);
    assert.equal(response.body.deleted, true);
    assert.deepEqual(h.created, []);
    assert.deepEqual(h.saved, []);
  });
}
