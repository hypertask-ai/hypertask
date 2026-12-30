const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { load } = require("./task-route-loader.cjs");

const taskSelect = {
  id: true,
  userId: true,
  title: true,
  status: true,
  dueDate: true,
  projectId: true,
  uniqueIndex: true,
  sectionId: true,
};
const blobOmit = { description: true, descriptionJson: true };
const taskRow = {
  id: 99,
  userId: 1,
  title: "Fixture",
  status: "Archive",
  dueDate: null,
  projectId: 15,
  uniqueIndex: 4,
  sectionId: 3,
  description: "Large body",
  descriptionJson: { type: "doc", content: [] },
};

const pick = (row, select) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !select || select[key]));
const without = (row, omit = {}) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !omit[key]));

function notificationHarness({ task = {}, spam = [] } = {}) {
  const reads = { task: [], spam: [] };
  const deleted = [];
  const pushes = [];
  const { default: dispatch } = loadModule(
    "src/utils/controllers/notifications/creation-service/createAndSendNotificationTaskMove.ts",
    {
      "@/lib/prisma": { default: {
        task: { findUnique: async (args) => {
          reads.task.push(args);
          return pick({ ...taskRow, ...task }, args.select);
        } },
        notification: {
          findMany: async (args) => {
            reads.spam.push(args);
            return spam.map((row) => pick(row, args.select));
          },
          deleteMany: async (args) => {
            deleted.push(args);
            return { count: spam.length };
          },
        },
        comment: { findMany: async () => [] },
        subscribedDevices: { findMany: async () => [{ id: "phone", userId: 1 }] },
      } },
      "../IdsToSendNotificationsTo": { default: async (_taskId, _senderId, creatorId) => [creatorId] },
      "./check-reminder_create-notification": {
        default: async (userId) => ({ userId, fromUser: { displayName: "Actor" } }),
      },
      "../../FCM": { sendDataNewCommentFCM: (body) => pushes.push(body) },
    },
  );
  return { dispatch, reads, deleted, pushes };
}

for (const { name, type, task, title, body } of [
  {
    name: "archive",
    type: "TaskArchived",
    title: 'Actor archived "Fixture"',
    body: '"Fixture" has been archived.',
  },
  {
    name: "unarchive",
    type: "TaskArchived",
    task: { status: "Normal" },
    title: 'Actor unarchived "Fixture"',
    body: '"Fixture" has been unarchived.',
  },
  {
    name: "due date set",
    type: "TaskDueDate",
    task: { dueDate: new Date(2026, 11, 30, 12) },
    title: 'Actor set a due date on "Fixture"',
    body: "Due 30 Dec 2026",
  },
  {
    name: "due date removed",
    type: "TaskDueDate",
    title: 'Actor removed the due date on "Fixture"',
    body: "Removed the due date.",
  },
  {
    name: "description update",
    type: "TaskUpdateDescription",
    title: 'Actor updated "Fixture"',
    body: '"Fixture" description has been updated',
  },
]) {
  test(`${name} notification keeps its payload with narrowed reads`, async () => {
    const { dispatch, reads, deleted, pushes } = notificationHarness({ task });
    assert.equal(await dispatch(6, type, 99, 15), true);
    assert.deepEqual(reads.task, [{ where: { id: 99 }, select: taskSelect }]);
    assert.equal(reads.spam.length, 1);
    assert.deepEqual(reads.spam[0].select, { id: true });
    assert.deepEqual(deleted, []);
    assert.deepEqual(pushes, [{
      type,
      notificationTitle: title,
      notificationBody: body,
      devices: [{ id: "phone", userId: 1 }],
      payload: { userId: 1, fromUser: { displayName: "Actor" } },
      taskId: 99,
      taskTitle: "Fixture",
      afterAppDomain: "detail/project-15/4",
    }]);
  });
}

test("id-only spam rows are still cleared and suppress the push", async () => {
  const { dispatch, reads, deleted, pushes } = notificationHarness({
    spam: [{ id: 501, message: "unused" }, { id: 502, message: "unused" }],
  });
  assert.equal(await dispatch(6, "TaskArchived", 99, 15), true);
  assert.deepEqual(reads.spam[0].select, { id: true });
  assert.deepEqual(deleted, [{ where: { id: { in: [501, 502] } } }]);
  assert.deepEqual(pushes, []);
});

for (const { name, query, orderBy } of [
  { name: "search", query: { searchQuery: "term" }, orderBy: { createdAt: "desc" } },
  { name: "default", query: {}, orderBy: { updatedAt: "desc" } },
]) {
  test(`unscheduled ${name} read omits description blobs and keeps the rest of the row`, async () => {
    const calls = [];
    const row = {
      ...taskRow,
      ticketNumber: "HTPR-4",
      project: { id: 15, title: "Board" },
      savedContent: [],
    };
    const route = load("src/lib/api/task-writes/unscheduled-read.ts", {
      "@/lib/prisma": { default: {
        project: { findMany: async () => [{ id: 15 }] },
        task: { findMany: async (args) => {
          calls.push(args);
          return [without(row, args.omit)];
        } },
      } },
      "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
      "@/lib/auth/agentScope": {
        agentScopeEnforced: () => false,
        withAgentScopeRequest: (_request, run) => run(),
        prepareAgentScope: async () => {},
      },
      "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 5 }) },
      "@/lib/auth/session": { SESSION_COOKIE: "session", verifySession: () => null },
    });
    const response = await route.GET(
      { headers: new Headers(), url: "https://example.test/api/tasks/getUnscheduled", query },
      { userId: 5 },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), [without(row, blobOmit)]);
    assert.equal(calls.length, 1);
    const [args] = calls;
    assert.deepEqual(args.omit, blobOmit);
    assert.equal(args.relationLoadStrategy, "join");
    assert.equal(args.take, 10);
    assert.deepEqual(args.orderBy, orderBy);
    assert.deepEqual(args.include, {
      project: { select: { id: true, title: true } },
      savedContent: { where: { userId: 5, commentId: null } },
    });
    assert.equal(args.where.OR?.[0].title.contains, query.searchQuery);
  });
}
