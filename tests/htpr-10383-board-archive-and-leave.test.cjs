const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

function matches(row, where) {
  if (where === null || typeof where !== "object") return row === where;
  return Object.entries(where).every(([key, value]) =>
    value && typeof value === "object" && !(value instanceof Date)
      ? ("not" in value ? row[key] !== value.not : row != null && matches(row[key], value))
      : row != null && row[key] === value);
}

function createArchiveFixture({ failProjectUpdate = false, p2025OnLock = false } = {}) {
  const manualArchiveTime = new Date("2026-11-15T10:00:00Z");
  const projects = [
    { id: 15, ownerId: 6, teamId: "team-1", name: "board-15", title: "Alpha", status: "Normal" },
    { id: 18, ownerId: 6, teamId: "team-1", name: "board-18", title: "Gone", status: "Deleted" },
    { id: 19, ownerId: 6, teamId: "team-1", name: "board-19", title: "Raced", status: "Archive" },
  ];
  const tasks = [
    { id: 101, projectId: 15, status: "Normal", archivedAt: null },
    { id: 102, projectId: 15, status: "Normal", parentTaskId: 101, archivedAt: null },
    { id: 103, projectId: 15, status: "Normal", archivedAt: new Date("2026-10-01T10:00:00Z") },
    { id: 104, projectId: 15, status: "Archive", archivedAt: manualArchiveTime },
    { id: 105, projectId: 15, status: "Deleted", archivedAt: null },
    { id: 106, projectId: 18, status: "Deleted", archivedAt: null },
  ];
  const notifications = [{ id: 1, projectId: 15, status: "Normal" }, { id: 2, projectId: 18, status: "Deleted" }];
  const calls = [];
  let txCount = 0;
  const updateMany = (rows, label) => async ({ where, data }) => {
    calls.push(label);
    const selected = rows.filter((row) => matches(row, where));
    for (const row of selected) Object.assign(row, data);
    return { count: selected.length };
  };
  const db = {
    $queryRaw: async () => { calls.push("lock"); return []; },
    project: {
      findUnique: async ({ where }) => { const row = projects.find((p) => matches(p, where)); return row ? { ...row } : null; },
      findUniqueOrThrow: async ({ where }) => {
        const row = p2025OnLock && where.id === 19 ? null : projects.find((p) => matches(p, where));
        if (!row) throw Object.assign(new Error("Record not found"), { code: "P2025" });
        return { ...row };
      },
      update: async ({ where, data }) => {
        calls.push("project.update");
        if (failProjectUpdate) throw new Error("Simulated project update failure");
        return Object.assign(projects.find((p) => matches(p, where)), data);
      },
    },
    task: { updateMany: updateMany(tasks, "task.updateMany") },
    notification: { updateMany: updateMany(notifications, "notification.updateMany") },
    favorites: { deleteMany: async () => { calls.push("favorites.deleteMany"); return { count: 1 }; } },
    $transaction: async (callback) => {
      txCount += 1;
      const snaps = [projects.map((r) => ({ ...r })), tasks.map((r) => ({ ...r })), notifications.map((r) => ({ ...r }))];
      try { return await callback(db); }
      catch (error) {
        projects.splice(0, projects.length, ...snaps[0]);
        tasks.splice(0, tasks.length, ...snaps[1]);
        notifications.splice(0, notifications.length, ...snaps[2]);
        throw error;
      }
    },
  };
  const stubs = {
    "@/lib/prisma": { default: db },
    "@/lib/planLimits": {
      isPlanLimitReachedError: () => false, planLimitResponse: () => ({ status: 402, body: {} }),
      isPlanLimitsEnabled: async () => false, isFreeScope: async () => false,
      lockPlanLimitScope: async () => {}, assertBoardRoom: async () => {},
      scopeForProject: (p) => (p.teamId ? { kind: "team", teamId: p.teamId } : { kind: "personal", ownerId: p.ownerId }),
    },
    "./isProjectAdmin": { default: async () => true },
    "./getFirst": { default: async () => ({ status: 200, json: { id: 99 } }) },
  };
  return {
    projects, tasks, notifications, calls, manualArchiveTime, getTxCount: () => txCount,
    archiveProject: loadModule("src/utils/controllers/projects/archiveProject.ts", stubs).default,
    boardQuota: loadModule("src/utils/controllers/projects/boardQuota.ts", stubs),
  };
}

function createLeaveFixture({ projectStatus = "Normal", ownerId = 6 } = {}) {
  const project = projectStatus === null ? null : { id: 15, ownerId, status: projectStatus, members: [], owner: { id: ownerId } };
  const members = [
    { id: 501, userId: 6, projectId: 15, agentId: null },
    { id: 502, userId: 6, projectId: 15, agentId: "agent-owner" },
    { id: 503, userId: 42, projectId: 15, agentId: null },
    { id: 504, userId: 42, projectId: 15, agentId: "agent-member" },
  ];
  const deletedIds = [];
  const db = {
    project: { findUnique: async () => project },
    member: {
      findFirst: async ({ where }) => members.find((row) => matches(row, where)) ?? null,
      findMany: async ({ where }) => members.filter((row) => matches(row, where)),
      delete: async ({ where }) => {
        deletedIds.push(where.id);
        const index = members.findIndex((row) => row.id === where.id);
        if (index === -1) throw new Error("Member not found");
        return members.splice(index, 1)[0];
      },
    },
  };
  const leaveProject = loadModule("src/utils/controllers/projects/leave.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/subscription": { stripe: {} },
    "./getFirst": { default: async () => ({ status: 200, json: { id: 16 } }) },
  }).default;
  return { leaveProject, members, deletedIds };
}

test("unarchiving a board restores board-archived tickets and preserves manual archives and deletes", async () => {
  const f = createArchiveFixture();
  assert.equal((await f.archiveProject(15, 6)).status, 200);
  assert.equal(f.projects[0].status, "Archive");
  assert.equal(f.getTxCount(), 1);
  assert.deepEqual(f.tasks.filter((t) => t.projectId === 15).map((t) => [t.id, t.status, t.archivedAt]), [
    [101, "Archive", null], [102, "Archive", null], [103, "Archive", null], [104, "Archive", f.manualArchiveTime], [105, "Deleted", null],
  ]);

  assert.equal((await f.archiveProject(15, 6)).status, 200);
  assert.equal(f.projects[0].status, "Normal");
  assert.equal(f.getTxCount(), 2);
  assert.deepEqual(f.tasks.filter((t) => t.projectId === 15).map((t) => [t.id, t.status, t.archivedAt]), [
    [101, "Normal", null], [102, "Normal", null], [103, "Normal", null], [104, "Archive", f.manualArchiveTime], [105, "Deleted", null],
  ]);
});

test("archive transition rolls back task and notification writes when the project update fails", async () => {
  const f = createArchiveFixture({ failProjectUpdate: true });
  assert.equal((await f.archiveProject(15, 6)).status, 500);
  assert.equal(f.getTxCount(), 1);
  assert.equal(f.projects[0].status, "Normal");
  assert.equal(f.tasks.find((t) => t.id === 101).status, "Normal");
  assert.equal(f.notifications[0].status, "Normal");
  assert.equal(f.calls.includes("favorites.deleteMany"), false);
});

test("archive toggle refuses deleted boards and concurrent deletions without resurrecting them", async () => {
  const deleted = createArchiveFixture();
  assert.equal((await deleted.archiveProject(18, 6)).status, 400);
  assert.equal(deleted.projects[1].status, "Deleted");
  assert.deepEqual(deleted.calls, []);

  const raced = createArchiveFixture({ p2025OnLock: true });
  assert.equal((await raced.archiveProject(19, 6)).status, 400);
  assert.equal(raced.projects[2].status, "Archive");
  assert.equal(raced.calls.includes("project.update"), false);
  assert.equal(raced.calls.includes("task.updateMany"), false);
});

test("shared updateProjectStatus blocks deleted boards and restores board-archived tickets", async () => {
  const f = createArchiveFixture();
  const actor = { actorUserId: 6, entryPoint: "mcp.projects.archive" };
  await assert.rejects(f.boardQuota.updateProjectStatus(18, "Normal", actor), (e) => f.boardQuota.isDeletedBoardError(e));
  await assert.rejects(f.boardQuota.updateProjectStatus(18, "Archive", actor), (e) => f.boardQuota.isDeletedBoardError(e));
  assert.equal(f.projects[1].status, "Deleted");

  await f.boardQuota.updateProjectStatus(15, "Archive", actor);
  assert.equal(f.tasks.find((t) => t.id === 101).status, "Archive");
  await f.boardQuota.updateProjectStatus(15, "Normal", actor);
  assert.equal(f.projects[0].status, "Normal");
  assert.equal(f.tasks.find((t) => t.id === 101).status, "Normal");
  assert.equal(f.tasks.find((t) => t.id === 104).status, "Archive");
  assert.equal(f.tasks.find((t) => t.id === 105).status, "Deleted");
});

test("board owners cannot leave their own board while non-owner members can", async () => {
  const ownerCase = createLeaveFixture();
  assert.equal((await ownerCase.leaveProject(15, 6)).status, 400);
  assert.deepEqual(ownerCase.deletedIds, []);
  assert.equal(ownerCase.members.length, 4);

  const memberCase = createLeaveFixture();
  assert.equal((await memberCase.leaveProject(15, 42)).status, 200);
  assert.deepEqual(memberCase.deletedIds, [504, 503]);
  assert.deepEqual(memberCase.members.map((row) => row.id), [501, 502]);
});

test("leave rejects missing and deleted boards without touching memberships", async () => {
  for (const projectStatus of [null, "Deleted"]) {
    const f = createLeaveFixture({ projectStatus });
    assert.equal((await f.leaveProject(15, 42)).status, 400);
    assert.deepEqual(f.deletedIds, []);
  }
});
