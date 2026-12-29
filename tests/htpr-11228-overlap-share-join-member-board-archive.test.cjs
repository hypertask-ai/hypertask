const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const settle = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function shareRow(shareType = "Domain") {
  return {
    id: "share-11228",
    projectId: 15,
    userId: 7,
    shareType,
    expired: false,
    expiredAt: null,
    task: { uniqueIndex: 11228, status: "Normal" },
  };
}

function shareHarness({ findUser, findShare, project = null }) {
  const calls = { users: [], shares: [], projects: [], additions: [] };
  const { default: membersShare } = loadModule("src/utils/controllers/members/share.ts", {
    "@/lib/prisma": {
      default: {
        user: { findUnique: (args) => { calls.users.push(args); return findUser(); } },
        taskSharing: { findFirst: (args) => { calls.shares.push(args); return findShare(); } },
        project: { findFirst: async (args) => { calls.projects.push(args); return project; } },
      },
    },
    "@/utils/controllers/tasks/getSharedTask": { isShareLinkLive: () => true },
    "./addExistingUserToProject": {
      addExistingUserToProject: async (...args) => { calls.additions.push(args); return { ok: true }; },
    },
  });
  return { membersShare, calls };
}

test("membersShare starts the user and share lookups together", async () => {
  const user = deferred();
  const share = deferred();
  const { membersShare, calls } = shareHarness({
    findUser: () => user.promise,
    findShare: () => share.promise,
    project: { id: 15 },
  });

  const pending = membersShare(985, "share-11228");
  await settle();
  const started = { users: calls.users.length, shares: calls.shares.length };
  const row = shareRow();
  user.resolve({ id: 985 });
  share.resolve(row);
  const result = await pending;

  assert.deepEqual(started, { users: 1, shares: 1 });
  assert.deepEqual(result, { status: 200, json: { taskShared: row, allowShare: true } });
  assert.deepEqual(calls.users, [{ where: { id: 985 }, select: { id: true } }]);
  assert.equal(calls.shares[0].relationLoadStrategy, "join");
  assert.equal(calls.projects.length, 1);
  assert.deepEqual(calls.projects[0].select, { id: true });
});

for (const [name, row] of [
  ["a live Anyone share", shareRow("Anyone")],
  ["a live Domain share", shareRow("Domain")],
  ["no share", null],
]) {
  test(`membersShare still answers User not found and adds nobody with ${name}`, async () => {
    const { membersShare, calls } = shareHarness({
      findUser: async () => null,
      findShare: async () => row,
      project: { id: 15 },
    });
    assert.deepEqual(await membersShare(985, "share-11228"), {
      status: 400,
      json: { message: "User not found", allowShare: false },
    });
    assert.deepEqual(calls.projects, []);
    assert.deepEqual(calls.additions, []);
  });
}

for (const [name, ownerId, memberRows, status, expected] of [
  ["owner", 7, [], "Normal", 200],
  ["member", 99, [{ id: 3, userId: 7, agentId: null }], "Normal", 200],
  ["agent-only membership", 99, [{ id: 4, userId: 7, agentId: "agent-1" }], "Normal", 201],
  ["non-member", 99, [{ id: 5, userId: 8, agentId: null }], "Normal", 201],
  ["archived board", 7, [], "Archive", 400],
  ["missing board", null, [], null, 400],
]) {
  test(`checkIfBoardMember resolves ${name} to ${expected} in one joined query`, async () => {
    const projectCalls = [];
    let memberCalls = 0;
    const { checkIfBoardMember } = loadModule("src/utils/controllers/tasks/getSharedTask.ts", {
      "@/lib/prisma": {
        default: {
          project: {
            findFirst: async (args) => {
              projectCalls.push(args);
              if (status === null || args.where.id !== 10 || args.where.status !== status) return null;
              const { where, take } = args.select.members;
              const members = memberRows
                .filter((row) => row.userId === where.userId && row.agentId === where.agentId)
                .slice(0, take)
                .map(({ id }) => ({ id }));
              return { id: 10, ownerId, members };
            },
          },
          member: { findFirst: async () => { memberCalls += 1; return null; } },
        },
      },
      "@/lib/tasks/sameBoardRelations": { stripForeignTaskRelations: (value) => value },
      "@/lib/tasks/waitingOnActivitySql": { visibleWaitingOnActivity: () => ({}) },
      "@/lib/tasks/redactWaitingActivities": { scrubStoredTaskSummary: async (content) => content },
      "@/lib/agents/publicAgent": {
        PRIVATE_AGENT_DISPLAY_NAME: "Private agent",
        redactAgentIdentitiesForPublicShare: (value) => value,
      },
    });

    assert.equal(await checkIfBoardMember(7, 10), expected);
    assert.equal(projectCalls.length, 1);
    assert.equal(projectCalls[0].relationLoadStrategy, "join");
    assert.equal(memberCalls, 0);
  });
}

function archiveHarness(currentStatus) {
  const notifications = deferred();
  const tasks = deferred();
  const calls = { notifications: [], tasks: [], projects: [] };
  const tx = {
    $queryRaw: async () => [],
    project: {
      findUniqueOrThrow: async () => ({ teamId: "team-1", ownerId: 6, status: currentStatus }),
      update: async (args) => { calls.projects.push(args); return { id: 15, status: args.data.status }; },
    },
    notification: { updateMany: (args) => { calls.notifications.push(args); return notifications.promise; } },
    task: { updateMany: (args) => { calls.tasks.push(args); return tasks.promise; } },
  };
  const { updateProjectStatus } = loadModule("src/utils/controllers/projects/boardQuota.ts", {
    "@/lib/prisma": { default: { $transaction: async (run) => run(tx) } },
    "@/lib/planLimits": {
      isPlanLimitsEnabled: async () => false,
      isFreeScope: async () => false,
      lockPlanLimitScope: async () => {},
      assertBoardRoom: async () => {},
      scopeForProject: () => ({ kind: "team", teamId: "team-1" }),
    },
  });
  return { updateProjectStatus, calls, notifications, tasks };
}

const actor = { actorUserId: 6, entryPoint: "projects.archive" };

for (const [name, from, to, taskWrite] of [
  ["archiving", "Normal", "Archive", {
    where: { projectId: 15, status: "Normal" }, data: { status: "Archive", archivedAt: null },
  }],
  ["restoring", "Archive", "Normal", {
    where: { projectId: 15, status: "Archive", archivedAt: null }, data: { status: "Normal" },
  }],
]) {
  test(`${name} a board starts notification and task writes together and updates the board after both`, async () => {
    const h = archiveHarness(from);
    const pending = h.updateProjectStatus(15, to, actor, { archiveNotifications: true });
    await settle();
    const started = { notifications: h.calls.notifications.length, tasks: h.calls.tasks.length };
    h.tasks.resolve({ count: 1 });
    await settle();
    const projectWritesBeforeBoth = h.calls.projects.length;
    h.notifications.resolve({ count: 1 });
    const result = await pending;

    assert.deepEqual(started, { notifications: 1, tasks: 1 });
    assert.equal(projectWritesBeforeBoth, 0);
    assert.deepEqual(result, { id: 15, status: to });
    assert.deepEqual(h.calls.notifications, [{ where: { projectId: 15 }, data: { status: "Archive" } }]);
    assert.deepEqual(h.calls.tasks, [taskWrite]);
    assert.equal(h.calls.projects.length, 1);
  });
}

test("archiving without archiveNotifications leaves notifications untouched", async () => {
  const h = archiveHarness("Normal");
  h.tasks.resolve({ count: 1 });
  await h.updateProjectStatus(15, "Archive", actor);
  assert.deepEqual(h.calls.notifications, []);
  assert.equal(h.calls.tasks.length, 1);
});
