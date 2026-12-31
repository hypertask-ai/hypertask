const assert = require("node:assert/strict");
const test = require("node:test");
const { actor, loadTs } = require("./slack-app-fixtures.cjs");

const ticket = { id: 10, projectId: 15, uniqueIndex: 10, ticketNumber: "TST-10", title: "Ticket", userId: 42, sectionId: 1, section: "Todo", status: "Normal", project: { title: "Web" } };
const dueDate = "2026-12-01";

function fixture({ users = [{ id: 43, email: "member@example.com", displayName: "Member" }], failing = [] } = {}) {
  const events = [], searches = [];
  const step = (name, value) => async () => {
    events.push(`${name}:start`);
    await new Promise((resolve) => setImmediate(resolve));
    events.push(`${name}:end`);
    if (failing.includes(name)) throw new Error(`${name} failed`);
    return value;
  };
  const noop = async () => undefined;
  const { executeSlackAction } = loadTs("src/lib/slack/actions.ts", {
    "@/lib/constants/constants": { PriorityConstants: [{ priority_index: 1, Priority_Value: "High" }] },
    "@/lib/slack/projectScope": { slackAccessibleProjectWhere: (teamId, userId) => ({ teamId, member: userId }) },
    "@/lib/mcp/tasks/mappers": { taskMcpGetInclude: () => ({}), mapTaskToMcpGetResponse: (row) => ({ ...row, boardTitle: "Web", totalComments: 0 }) },
    "@/lib/mcp/tasks/services": { setTaskLabels: step("labels") },
    "@/lib/prisma": { default: {
      project: {
        findFirst: step("resolve-project", { id: 15, title: "Web", uniqueIdentifier: "TST" }),
        findMany: step("accessible-projects", [{ id: 15 }, { id: 16 }]),
        findUnique: step("members", { ownerId: 42, members: [{ userId: 43 }] }),
      },
      section: { findFirst: async () => ({ id: 1, section_title: "Todo" }) },
      task: { findFirst: async () => ticket, findMany: async () => [ticket], count: async () => 1 },
      user: { findMany: async () => users },
      priority: { findUnique: step("priority", null), upsert: noop },
    } },
    "@/lib/realtime/server": { broadcastBoardChange: noop, broadcastInboxChange: noop, broadcastTaskChange: noop, broadcastTaskComment: noop },
    "@/utils/controllers/tasks/duedateQueue": { cancelDueDateJob: step("cancel"), scheduleDueDateJob: step("schedule") },
    "@/lib/queues/generateSummary": { default: noop },
    "@/utils/controllers/activities/createArchiveActivity": { default: noop },
    "@/utils/controllers/activities/CreatePriorityActivity": { default: noop },
    "@/utils/controllers/activities/createTaskDueDateActivity": { default: noop },
    "@/utils/controllers/assignees/assign": { default: step("assign", { status: 200, json: {} }) },
    "@/utils/controllers/comments/createCommentService": {},
    "@/utils/controllers/followers/createFollowerService": {},
    "@/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove": { default: noop },
    "@/utils/controllers/notifications/broadcastInboxForTask": { broadcastInboxForTask: noop },
    "@/utils/controllers/notifications/getAll": { default: noop },
    "@/utils/controllers/search/document": { turbopufferSearchTaskIds: async (options) => { searches.push(options); return [10]; } },
    "@/utils/controllers/tasks/createTaskCore": { createTaskCore: async () => ({ task: ticket }) },
    "@/utils/controllers/tasks/single": { updateTaskSingle: async () => ({ status: 200 }) },
    "@/utils/controllers/turbopuffer/turbopufferHelper": { upsertTaskToTurbopuffer: noop },
    "@/utils/controllers/urls/extractUrlsFromContent": {},
    "@/utils/helperFunctions/markdownToHtml": { markdownToHtml: (value) => value },
    "@/utils/helperFunctions/sanitizeRichHtml": { sanitizeRichHtml: (value) => value },
    "@/utils/generateRank": { default: () => "rank" },
  });
  return { events, searches, run: (action, params) => executeSlackAction(actor, { action, params }) };
}

function assertBefore(events, earlier, later) {
  assert.ok(events.includes(earlier) && events.includes(later), `${earlier} and ${later} in ${events}`);
  assert.ok(events.indexOf(earlier) < events.indexOf(later), `${earlier} before ${later} in ${events}`);
}

function assertOverlap(events, first, second) {
  assertBefore(events, `${first}:start`, `${second}:end`);
  assertBefore(events, `${second}:start`, `${first}:end`);
}

test("searching one board skips the accessible board list", async () => {
  const { run, events, searches } = fixture();
  assert.match(JSON.stringify(await run("search_tasks", { query: "Ticket", project: "Web" })), /TST-10/);
  assert.deepEqual(events, ["resolve-project:start", "resolve-project:end"]);
  assert.deepEqual(searches[0].projectIds, [15]);
});

test("searching without a board covers every accessible board", async () => {
  const { run, events, searches } = fixture();
  await run("search_tasks", { query: "Ticket" });
  assert.deepEqual(events, ["accessible-projects:start", "accessible-projects:end"]);
  assert.deepEqual(searches[0].projectIds, [15, 16]);
});

test("creating a task overlaps labels with assignee lookup and finishes assignment before scheduling", async () => {
  const { run, events } = fixture();
  const blocks = await run("create_task", { title: "Ticket", project: "Web", labels: ["bug"], assignee: "Member", dueDate });
  assert.match(JSON.stringify(blocks), /Task created!/);
  assertOverlap(events, "labels", "members");
  assertBefore(events, "labels:end", "assign:start");
  assertBefore(events, "assign:end", "schedule:start");
});

test("a missing assignee is reported before assignment or scheduling", async () => {
  const { run, events } = fixture({ users: [] });
  const blocks = await run("create_task", { title: "Ticket", project: "Web", labels: ["bug"], assignee: "Ghost", dueDate });
  assert.equal(blocks[0].text.text, ':x: Task TST-10 was created, but assignee "Ghost" was not found in the project.');
  assert.ok(events.includes("labels:end"));
  assert.ok(!events.includes("assign:start") && !events.includes("schedule:start"));
});

test("the earlier follow-up failure wins", async () => {
  const params = { title: "Ticket", project: "Web", labels: ["bug"], assignee: "Member", dueDate };
  const early = fixture({ failing: ["labels", "members"] });
  await assert.rejects(early.run("create_task", params), /labels failed/);
  assert.ok(!early.events.includes("assign:start") && !early.events.includes("schedule:start"));
  const assignFailure = fixture({ failing: ["assign", "schedule"] });
  await assert.rejects(assignFailure.run("create_task", params), /assign failed/);
  assert.ok(!assignFailure.events.includes("schedule:start"));
});

test("updating priority overlaps the due date job while cancel still precedes schedule", async () => {
  const { run, events } = fixture();
  await run("update_task", { ticket: "TST-10", priority: "High", status: "Archive", dueDate });
  assertOverlap(events, "priority", "cancel");
  assertBefore(events, "cancel:end", "schedule:start");
  assert.equal(events.filter((event) => event === "cancel:start").length, 1);
});
