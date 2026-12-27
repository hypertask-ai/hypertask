const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

test("leaving a board joins members and owner and still refuses the board owner", async () => {
  const queries = [];
  const { default: leaveProject } = loadModule("src/utils/controllers/projects/leave.ts", {
    "@/lib/prisma": {
      default: {
        project: {
          findUnique: async (query) => {
            queries.push(query);
            return { id: 15, ownerId: 6, status: "Normal", members: [], owner: { id: 6 } };
          },
        },
      },
    },
    "@/lib/subscription": {},
    "./getFirst": { default: async () => assert.fail("the owner must not be moved to another board") },
  });

  assert.deepEqual(await leaveProject(15, 6), {
    status: 400,
    json: { message: "Board owner cannot leave this board" },
  });
  assert.deepEqual(queries, [
    {
      relationLoadStrategy: "join",
      where: { id: 15 },
      include: { members: true, owner: true },
    },
  ]);
});

test("opening a shared task link joins the task and still adds the visitor to the board", async () => {
  const queries = [];
  const additions = [];
  const taskShared = {
    id: "share-1",
    projectId: 15,
    userId: 7,
    shareType: "Anyone",
    expired: false,
    expiredAt: null,
    task: { uniqueIndex: 11066, status: "Normal" },
  };
  const { default: membersShare } = loadModule("src/utils/controllers/members/share.ts", {
    "@/lib/prisma": {
      default: {
        user: { findUnique: async () => ({ id: 985 }) },
        taskSharing: {
          findFirst: async (query) => {
            queries.push(query);
            return taskShared;
          },
        },
      },
    },
    "@/utils/controllers/tasks/getSharedTask": { isShareLinkLive: (share) => share === taskShared },
    "./addExistingUserToProject": {
      addExistingUserToProject: async (...args) => {
        additions.push(args);
        return { ok: true, outcome: "added" };
      },
    },
  });

  assert.deepEqual(await membersShare(985, "share-1"), {
    status: 200,
    json: { taskShared, allowShare: true },
  });
  assert.deepEqual(additions, [[15, 985, 7]]);
  assert.deepEqual(queries, [
    {
      relationLoadStrategy: "join",
      where: { id: "share-1" },
      include: { task: { select: { uniqueIndex: true, status: true } } },
    },
  ]);
});
