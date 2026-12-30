const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const actor = { id: 6, displayName: "Owner", email: "owner@example.invalid" };
const TASK = { id: 42, projectId: 15, sectionId: 1, uniqueIndex: 11444, title: "Assign task", ticketNumber: "HTPR-11444" };
const BLOBS_OMITTED = { descriptionJson: true, description: true };
const OFF_BOARD = "Agent is not a member of this board. Add the agent to the board before assigning.";
const rejecting = (message) => () => { throw new Error(message); };

function harness({ task = () => TASK, agent = () => ({ userId: 9 }), onBoard = true } = {}) {
  const calls = { task: [], agent: [], board: [] };
  let gate;
  const read = (name, result) => async (args) => {
    calls[name].push(args);
    await gate;
    return result();
  };
  const prisma = {
    task: { findUnique: read("task", task) },
    agent: { findFirst: read("agent", agent) },
    assignees: { findMany: async () => [] },
  };
  const { default: assign, clearHumanAssignees } = loadModule("src/utils/controllers/assignees/assign.ts", {
    "@/lib/identity": { userIdSchema: { parse: (value) => value } },
    "../FCM": { sendDataNewCommentFCM: async () => {} },
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": { HTPR_11154_MERGE_ASSIGNEE_REMOVERS_FLAG: "htpr-11154-merge-assignee-removers", ...stubFlags({ "htpr-11154-merge-assignee-removers": true }) },
    "../activities/createAssignedActivity": { default: async () => 77, assignmentActivityUserSelect: {} },
    "../notifications/creation-service/check-reminder_create-notification": { default: async () => null },
    "../notifications/agentActionRecipients": { shouldSkipSelfAssign: () => false },
    "../notifications/sendAssignEmail": { sendAssignEmail: () => {} },
    "@/utils": { taskBaseUri: "https://app.example/" },
    "@/utils/controllers/agents/boardMembers": {
      isAgentOnBoard: async (...args) => { calls.board.push(args); return onBoard; },
    },
    "@/lib/mcp/tasks/services": { validateProjectMemberIds: async () => ({ invalidIds: [] }) },
    "@/lib/agents/publicAgent": { publicAgentSelect: {} },
    "@/lib/agents/visibility": { boardAgentVisibilityWhere: (viewerId) => ({ viewerId }) },
    "@/lib/agentWebhooks/outbox": { publishAgentWebhookDeliveries: async () => {} },
    "@/lib/mcp/webhooks/outbox": { publishBoardWebhookDeliveries: async () => {} },
    "@/lib/mcp/tasks/agentMutationFence": { AgentMutationLeaseConflictError: class extends Error {} },
  });
  return {
    calls,
    clearHumanAssignees,
    assignAgent: (intent) => assign(actor, undefined, TASK.id, "agent-1", undefined, { intent }),
    assignPerson: (intent) => assign(actor, 9, TASK.id, undefined, undefined, { intent }),
    hold() {
      let release;
      gate = new Promise((resolve) => { release = resolve; });
      return release;
    },
  };
}

test("assigning and clearing read the task without its description blobs", async () => {
  const h = harness({ task: () => null });
  await h.assignPerson("assign");
  const cleared = await h.clearHumanAssignees(actor, TASK.id);
  const expected = { where: { id: TASK.id }, omit: BLOBS_OMITTED };
  assert.deepEqual(h.calls.task, [expected, expected]);
  assert.deepEqual(cleared, { status: 400, json: { message: "Task not found" } });
});

test("agent assignment starts the task and agent reads before either settles", async () => {
  const h = harness({ onBoard: false });
  const release = h.hold();
  const pending = h.assignAgent("assign");
  await nextTurn();
  const startedWhileHeld = [h.calls.task.length, h.calls.agent.length, h.calls.board.length];
  release();
  const result = await pending;
  assert.deepEqual(startedWhileHeld, [1, 1, 0]);
  assert.deepEqual(h.calls.agent[0].where, { id: "agent-1", revokedAt: null, viewerId: actor.id });
  assert.deepEqual(h.calls.board, [[TASK.projectId, "agent-1"]]);
  assert.deepEqual(result, { status: 400, json: { message: OFF_BOARD } });
});

for (const [label, overrides, status, message] of [
  ["a missing task beats a rejected agent read", { task: () => null, agent: rejecting("agent") }, 400, "Task not found"],
  ["a missing task beats a hidden agent", { task: () => null, agent: () => null }, 400, "Task not found"],
  ["a hidden agent is refused", { agent: () => null }, 400, OFF_BOARD],
  ["a rejected agent read stays an internal error", { agent: rejecting("agent") }, 500, "Internal server error"],
  ["a rejected task read stays an internal error", { task: rejecting("task"), agent: () => null }, 500, "Internal server error"],
]) {
  test(`${label} without a board membership lookup`, async () => {
    const h = harness(overrides);
    assert.deepEqual(await h.assignAgent("assign"), { status, json: { message } });
    assert.deepEqual(h.calls.board, []);
  });
}

test("unassigning a visible agent skips the board lookup and still finds revoked agents", async () => {
  const h = harness({ onBoard: false });
  const result = await h.assignAgent("unassign");
  assert.equal(result.status, 200);
  assert.equal(result.json.assignmentOutcome, "already-unassigned");
  assert.deepEqual(h.calls.board, []);
  assert.deepEqual(h.calls.agent[0].where, { id: "agent-1", viewerId: actor.id });
});

test("person assignment never reads an agent", async () => {
  const h = harness({ task: () => null });
  await h.assignPerson("assign");
  assert.equal(h.calls.task.length, 1);
  assert.deepEqual(h.calls.agent, []);
});
