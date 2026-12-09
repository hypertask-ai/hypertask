const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const h = load("src/utils/controllers/tasks/singleTaskFieldHelpers.ts");

test("field normalization rejects nested writes and preserves omitted fields", () => {
  assert.equal(h.hasNestedTaskWrites({ title: "Task", dueDate: new Date(), labels: [] }), false);
  for (const key of ["connect", "create", "disconnect", "update", "upsert"]) assert.equal(h.hasNestedTaskWrites({ relation: { [key]: {} } }), true);
  assert.equal(h.hasNestedTaskWrites({ relation: Object.assign(Object.create(null), { set: [] }) }), true);
  const before = { title: "Old", status: "Normal", parentTaskId: 3 };
  const data = h.taskUpdateData(before, { title: undefined, parentTaskId: null, status: "Archive" });
  assert.equal(data.title, "Old"); assert.equal(data.parentTaskId, null);
  assert.ok(data.archivedAt instanceof Date); assert.equal(data.deletedAt, null);
  assert.deepEqual(before, { title: "Old", status: "Normal", parentTaskId: 3 });
});
test("webhook diffs retain section references and separate agent fields", () => {
  const before = { sectionId: 1, status: "Normal", dueDate: null };
  assert.deepEqual(h.taskFieldChanges(before, { ...before }, []), { changes: {}, agentChanges: {} });
  const { changes, agentChanges } = h.taskFieldChanges(before, { sectionId: null, status: "Archive", dueDate: new Date(0) }, [{ id: 1, section_title: "Doing" }]);
  assert.deepEqual(changes, { section: { from: { id: 1, title: "Doing" }, to: null }, status: { from: "Normal", to: "Archive" }, dueDate: { from: null, to: new Date(0).toISOString() } });
  assert.deepEqual(agentChanges, { section: changes.section, status: changes.status });
});
test("event builders preserve actors, guards, summary scope and read filters", () => {
  const user = { id: 7, displayName: null, photoURL: "old" };
  assert.deepEqual(h.descriptionActivityBody(user, { photoURL: null }, null), { type: "TaskDescriptionUpdate", data: { fromUserId: 7, fromUserDisplayName: "", fromUser: { ...user, photoURL: undefined }, fromAgent: null } });
  assert.equal(h.descriptionActivityBody(user, null, null).data.fromUser, user);
  assert.deepEqual(h.taskUpdateWhere(2, { expectedStatus: "Normal", expectedSectionId: null, expectedProjectId: 15, expectedAssigneeAgentId: "agent" }), { id: 2, status: "Normal", projectId: 15, sectionId: null, assignees: { some: { agentId: "agent" } } });
  assert.deepEqual(h.taskUpdateWhere(2, {}), { id: 2 });
  assert.deepEqual(h.taskSummaryOptions(2, undefined, 7, {}, false, false), { taskId: 2, agentId: null, ownerUserId: 7, activityOnlyOwnerId: 7 });
  assert.equal(h.taskSummaryOptions(2, "agent", 7, { projectId: 15 }, false, false).activityOnlyOwnerId, null);
  assert.equal(h.taskInclude.description_, true);
  assert.deepEqual(h.singleTaskReadInclude.subTasks.where, { status: { not: "Deleted" } });
  assert.deepEqual(h.singleTaskReadInclude.parentTask.include.subTasks.where, { status: { not: "Deleted" } });
});
