const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");
const helpers = load("src/utils/controllers/tasks/singleTaskHelpers.ts");

test("observation gates preserve labels, deduplicate and respect completion", () => {
  const open = '<li data-checked="false"><p>Observation: watch production</p></li>';
  assert.deepEqual(helpers.openObservationGates(null, open, open), ["Observation: watch production"]);
  assert.deepEqual(helpers.openObservationGates(open.replace("false", "true")), []);
  assert.deepEqual(helpers.openObservationGates("<p>Observation gate: still open.</p>"), ["Observation gate: still open."]);
  assert.deepEqual(helpers.openObservationGates("<p>Observation gate: not unfinished.</p>"), []);
  assert.equal(helpers.openObservationGateMessage(["watch"]), 'Cannot mark this ticket done. The full-day observation gate is still unfinished: "watch".');
});

test("explicit done metadata overrides inferred column names", () => {
  assert.equal(helpers.destinationIsDoneColumn({ section_title: " Released ", isDone: null }), true);
  assert.equal(helpers.destinationIsDoneColumn({ section_title: "Done", isDone: false }), false);
  assert.equal(helpers.destinationIsDoneColumn({ section_title: "Review", isDone: true }), true);
  assert.equal(helpers.destinationIsDoneColumn({ section_title: "Review", isDone: null }), false);
});

test("task identity conflicts require the exact Prisma constraint", () => {
  const { Prisma } = require("@prisma/client");
  const conflict = (target) => new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test", meta: { target } });
  assert.equal(helpers.isTaskIdentityConflict(conflict(["projectId", "uniqueIndex"])), true);
  assert.equal(helpers.isTaskIdentityConflict(conflict(["id"])), false);
  assert.equal(helpers.isTaskIdentityConflict({ code: "P2002", meta: { target: ["projectId", "uniqueIndex"] } }), false);
});

test("task update payload includes only public identity, changes and actor", () => {
  const task = { id: 1, ticketNumber: "HTPR-1", projectId: 15, title: "Task", private: "hidden" };
  const changes = { status: { from: "Normal", to: "Archive" } };
  assert.deepEqual(helpers.taskUpdatedEvent(task, changes, 6), {
    event: "task.updated", data: { task: { id: 1, ticketNumber: "HTPR-1", projectId: 15, title: "Task" }, changes, actor: { userId: 6, agentId: null } },
  });
  assert.deepEqual(helpers.taskUpdatedEvent(task, {}, 6, "agent-1").data.actor, { userId: 6, agentId: "agent-1" });
});
