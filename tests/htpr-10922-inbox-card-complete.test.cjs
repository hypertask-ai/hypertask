const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const VIEWER = 985;
const inbox = loadModule("src/utils/controllers/notifications/getAll.ts", { "@/lib/prisma": { __esModule: true, default: {} } });

test("the inbox loads the names and the time setting the details card starts with", () => {
  const { project, task } = inbox.notificationInboxInclude(VIEWER, true);
  assert.equal(project.select.timeTrackingEnabled, true);
  assert.equal(project.select.staleWarnDays, true);
  assert.equal(task.select.assignees.select.user.select.displayName, true);
  assert.equal(task.select.assignees.select.agent.select.displayName, true);
  assert.equal("email" in task.select.assignees.select.user.select, false);
});

test("the inbox leaves out someone else's private agent, as the full ticket does", () => {
  assert.deepEqual(inbox.inboxTaskSelect(VIEWER).assignees.where, {
    OR: [{ agentId: null }, { agent: { OR: [{ userId: VIEWER }, { visibility: "TEAM" }] } }],
  });
});

test("a ticket opened from the inbox brings its project along", () => {
  const { ticketFromInbox } = loadModule("src/components/notifications/inboxSplit/inboxSplitHelpers.ts", {});
  const task = { id: 42, title: "Ticket" };
  const project = { id: 15, title: "Product", timeTrackingEnabled: true, section: [{ section_title: "Todo" }] };
  const opened = ticketFromInbox({ task, project });
  assert.equal(opened.project.title, "Product");
  assert.equal(opened.project.timeTrackingEnabled, true);
  assert.equal(opened.project.section, undefined);
  assert.equal(ticketFromInbox({ task: { ...task, project: { title: "Own" } }, project }).project.title, "Own");
  assert.equal(ticketFromInbox({ task: undefined, project }), undefined);
});
