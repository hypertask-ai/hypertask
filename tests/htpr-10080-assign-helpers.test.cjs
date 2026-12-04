const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const { isAssigneeUniqueIndexError, assigneeWebhookEvent, assigneeAgentSelect } = load("src/utils/controllers/assignees/assignHelpers.ts");

test("assignee conflicts recognize person and agent indexes only", () => {
  for (const index of ["Assignees_taskId_userId_person_key", "Assignees_taskId_agentId_key"]) {
    assert.equal(isAssigneeUniqueIndexError({ code: "P2002", meta: { target: [index] } }), true);
    assert.equal(isAssigneeUniqueIndexError({ code: "P2002", meta: { driverAdapterError: { cause: { originalMessage: `duplicate ${index}` } } } }), true);
  }
  for (const error of [null, undefined, new Error("failure"), { code: "P2034" }, { code: "P2002" }, { code: "P2002", meta: { target: "User_email_key" } }]) {
    assert.equal(isAssigneeUniqueIndexError(error), false);
  }
});

test("assignment events keep person, agent and actor identities separate", () => {
  const task = { id: 99, ticketNumber: "HTPR-1", projectId: 15, title: "Task", private: "hidden" };
  for (const action of ["assigned", "unassigned"]) {
    assert.deepEqual(assigneeWebhookEvent(action, task, 1, 6, "agent-6", 7, "actor-7"), {
      event: `task.${action}`, data: {
        task: { id: 1, ticketNumber: "HTPR-1", projectId: 15, title: "Task" }, action,
        assignee: { userId: 6, agentId: "agent-6" }, actor: { userId: 7, agentId: "actor-7" },
      },
    });
    const human = assigneeWebhookEvent(action, task, 1, 6, undefined, 7);
    assert.deepEqual(human.data.assignee, { userId: 6, agentId: null });
    assert.deepEqual(human.data.actor, { userId: 7, agentId: null });
  }
  assert.deepEqual(assigneeAgentSelect, { id: true, userId: true, photoURL: true, displayName: true });
});
