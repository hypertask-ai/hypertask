const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function matches(row, where) {
  if (where === null || typeof where !== "object") return row === where;
  return Object.entries(where).every(([key, value]) => {
    if (key === "AND") return value.every((part) => matches(row, part));
    if (key === "OR") return value.some((part) => matches(row, part));
    if (key === "NOT") return !matches(row, value);
    if (key === "in") return value.includes(row);
    if (key === "not") return !matches(row, value);
    if (key === "some") return row.some((item) => matches(item, value));
    if (key === "every") return row.every((item) => matches(item, value));
    return row != null && matches(row[key], value);
  });
}

function fixture({ admin = true } = {}) {
  const projects = [
    { id: 15, ownerId: 6, members: [], status: "Normal" },
    { id: 16, ownerId: 6, members: [], status: "Normal" },
    { id: 17, ownerId: 6, members: [], status: "Archive" },
    { id: 18, ownerId: 6, members: [], status: "Deleted" },
  ];
  const tasks = [
    { id: 101, projectId: 15, status: "Normal", waitingOnUserId: 6, archivedAt: null },
    { id: 102, projectId: 15, status: "Archive", archivedAt: new Date("2026-11-30T12:00:00Z") },
    { id: 103, projectId: 15, status: "Deleted", archivedAt: null },
    { id: 104, projectId: 15, status: "Normal", parentTaskId: 101, archivedAt: null },
    { id: 201, projectId: 16, status: "Normal" },
    { id: 202, projectId: 16, status: "Archive" },
    { id: 301, projectId: 17, status: "Normal", waitingOnUserId: 6 },
    { id: 302, projectId: 17, status: "Archive" },
    { id: 401, projectId: 18, status: "Normal" },
  ].map((task) => ({
    ...task,
    project: projects.find((project) => project.id === task.projectId),
    Reminders: [],
    notifications: [],
    user: { id: 6 },
    createdAt: new Date("2026-12-01T12:00:00Z"),
    sectionChangedAt: new Date("2026-12-01T12:00:00Z"),
  }));
  const notifications = tasks.map((task) => ({
    id: task.id,
    taskId: task.id,
    task,
    projectId: task.projectId,
    project: task.project,
    userId: 6,
    agentId: null,
    fromUserId: 9,
    fromAgentId: null,
    archivedAt: null,
    status: "Normal",
    type: "Comment",
    seen: false,
    returnedFromReminders: [202, 302].includes(task.id),
    createdAt: new Date("2026-12-01T12:00:00Z"),
  }));
  const updateMany = (rows) => async ({ where, data }) => {
    const selected = rows.filter((row) => matches(row, where));
    selected.forEach((row) => Object.assign(row, data));
    return { count: selected.length };
  };
  const selectionQueries = [];
  const db = {
    project: {
      findUnique: async ({ where }) => projects.find((project) => matches(project, where)),
      findUniqueOrThrow: async ({ where }) => {
        const project = projects.find((row) => matches(row, where));
        if (!project) throw Object.assign(new Error("Not found"), { code: "P2025" });
        return project;
      },
      update: async ({ where, data }) => Object.assign(projects.find((project) => matches(project, where)), data),
    },
    $transaction: async (run) => run(db),
    task: {
      updateMany: updateMany(tasks),
      findMany: async ({ where }) => tasks.filter((task) => matches(task, where)),
    },
    notification: {
      updateMany: updateMany(notifications),
      findMany: async ({ where }) => notifications.filter((row) => matches(row, where)),
      groupBy: async () => [],
    },
    favorites: { deleteMany: async () => ({ count: 0 }) },
    userSetting: { findUnique: async () => null },
    user: { findMany: async () => [] },
    taskReadState: { findMany: async () => [] },
    agent: {
      findFirst: async ({ include }) => ({
        notificationsToAgent: notifications.filter((row) => matches(row, include.notificationsToAgent.where)),
      }),
    },
    $queryRaw: async (query) => {
      if (!query.sql.includes("SELECT selected.id")) return [];
      selectionQueries.push(query);
      return notifications.map(({ id }) => ({ id }));
    },
  };
  const stubs = {
    "@/lib/prisma": { default: db },
    "@/lib/flags": { isFeatureEnabled: async () => false },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => true },
    "@/utils/controllers/notifications/boardAccess": { notificationBoardAccessWhere: () => ({}) },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({ ownerId: 6 }) },
    "@/utils/helperFunctions/helperFunctions": { getInboxTabs: (rows) => ({ data: [rows] }) },
    "@/utils/controllers/notifications/quietOwnerInbox": { markQuietAgentMentions: async (_db, _userId, rows) => rows },
    "@/lib/planLimits": { isPlanLimitReachedError: () => false, isPlanLimitsEnabled: async () => false },
    "./isProjectAdmin": { default: async () => admin },
    "./getFirst": { default: async () => ({ status: 200, json: { id: 16 } }) },
  };
  const inbox = loadModule("src/utils/controllers/notifications/getAll.ts", stubs);
  return {
    projects, tasks, notifications, selectionQueries,
    archive: loadModule("src/utils/controllers/projects/archiveProject.ts", stubs).default,
    archiveShared: () => loadModule("src/utils/controllers/projects/boardQuota.ts", stubs)
      .updateProjectStatus(15, "Archive", { actorUserId: 6, entryPoint: "mcp.projects.archive" }),
    inbox: (agentId) => inbox.getInboxNotifications(6, db, {}, agentId),
    fullInbox: () => inbox.default("6"),
    count: loadModule("src/utils/controllers/notifications/getCount.ts", stubs).default,
    agentInbox: () => loadModule("src/utils/controllers/notifications/getStructuredInboxForAgent.ts", stubs)
      .getStructuredInboxForAgent({ userId: 6, agentId: "test-agent" }),
  };
}

const ids = (rows) => rows.map((row) => row.taskId).sort((a, b) => a - b);

test("archiving a board archives only its active tickets, including subtasks, and removes them from Inbox", async () => {
  const f = fixture();
  assert.equal((await f.inbox()).some((row) => row.taskId === 101), true);
  assert.equal((await f.archive(15, 6)).status, 200);
  assert.equal(f.projects[0].status, "Archive");
  assert.deepEqual(f.tasks.map(({ id, status }) => [id, status]), [
    [101, "Archive"], [102, "Archive"], [103, "Deleted"], [104, "Archive"],
    [201, "Normal"], [202, "Archive"], [301, "Normal"], [302, "Archive"], [401, "Normal"],
  ]);
  assert.deepEqual(ids(await f.inbox()), [201, 202]);
});

test("the shared MCP and AI board archive path also archives only active tickets", async () => {
  const f = fixture();
  assert.equal((await f.archiveShared()).status, "Archive");
  assert.deepEqual(f.tasks.filter((task) => task.projectId === 15).map((task) => task.status), [
    "Archive", "Archive", "Deleted", "Archive",
  ]);
  assert.deepEqual(ids(await f.inbox()), [201, 202]);
});

for (const agentId of [undefined, "test-agent"]) {
  test(`Inbox excludes already-archived boards and keeps active-board reminders (${agentId ? "scoped" : "SQL"})`, async () => {
    const f = fixture();
    assert.deepEqual(ids(await f.inbox(agentId)), [101, 104, 201, 202]);
    assert.equal(f.tasks.find((task) => task.id === 301).status, "Normal");
    if (!agentId) assert.match(f.selectionQueries[0].sql, /p\."status" = 'Normal'::"Status"/);
  });
}

test("Inbox count excludes archived-board tickets, including returned reminders", async () => {
  const f = fixture();
  assert.deepEqual(await f.count(6), { status: 200, json: { all: 4, unseen: 1 } });
  await f.archive(15, 6);
  assert.deepEqual(await f.count(6), { status: 200, json: { all: 2, unseen: 1 } });
});

test("agent Inbox hides active tickets left on archived boards", async () => {
  const f = fixture();
  const response = await f.agentInbox();
  assert.equal(response.ok, true);
  assert.deepEqual(ids(response.notifications), [101, 104, 201]);
  await f.archive(15, 6);
  assert.deepEqual(ids((await f.agentInbox()).notifications), [201]);
});

test("synthetic waiting-on-you rows cannot leak from already-archived boards", async () => {
  const f = fixture();
  f.notifications.length = 0;
  const response = await f.fullInbox();
  assert.equal(response.status, 200);
  assert.deepEqual(ids(response.json.notifications), [101]);
  assert.deepEqual(ids(response.json.structuredData.data[0]), [101]);
});

test("restoring a board restores board-archived tickets and leaves manually archived and deleted tickets unchanged", async () => {
  const f = fixture();
  assert.equal((await f.archive(15, 6)).status, 200);
  assert.equal((await f.archive(15, 6)).status, 200);
  assert.equal(f.projects[0].status, "Normal");
  assert.deepEqual(f.tasks.filter((task) => task.projectId === 15).map((task) => task.status), [
    "Normal", "Archive", "Deleted", "Normal",
  ]);
  assert.deepEqual(ids(await f.inbox()), [201, 202]);
});

test("a caller without board admin rights cannot archive any tickets", async () => {
  const f = fixture({ admin: false });
  assert.equal((await f.archive(15, 6)).status, 401);
  assert.equal(f.projects[0].status, "Normal");
  assert.equal(f.tasks[0].status, "Normal");
  assert.equal(f.tasks[2].status, "Deleted");
  assert.deepEqual(ids(await f.inbox()), [101, 104, 201, 202]);
});
