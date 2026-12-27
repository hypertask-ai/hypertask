const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function loadTrash(project) {
  const calls = [];
  const { default: getTrashByProjectId } = loadModule(
    "src/utils/controllers/trash/getByProjectId.ts",
    {
      "@/lib/agents/publicAgent": {},
      "@/lib/agents/visibility": {},
      "@/lib/cycles": {},
      "@/utils/controllers/notifications/visibleInboxScope": {},
      "@/lib/prisma": {
        default: {
          project: {
            findFirst: async (query) => {
              calls.push(query);
              return project;
            },
          },
        },
      },
    },
  );
  return { getTrashByProjectId, calls };
}

function loadServerActions(viewer, team) {
  const calls = [];
  const prisma = {
    team: {
      findFirst: async (query) => {
        calls.push(query);
        return team;
      },
    },
  };
  const actions = loadModule("src/lib/serverActions/index.ts", {
    "next/headers": {},
    "../prisma": { default: prisma },
    "./actionUser": { actionUserIdOrNull: async () => viewer },
    "./uploadAttachmentToAICustomInstruction": {},
    "@/lib/constants/APIRouteConstants": {},
    "@/utils/api/invite/generatePublicInviteController": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/teams/getTeamAiSettingsForViewer": {
      teamAiSettingsViewerWhere: (userId, accountId, teamId) => ({
        id: teamId,
        userId,
      }),
    },
  });
  return { getTeamById: actions.getTeamById, calls };
}

test("getTrashByProjectId joins tasks and returns only deleted ones", async () => {
  const { getTrashByProjectId, calls } = loadTrash({
    id: 15,
    status: "Normal",
    tasks: [
      { id: 1, status: "Deleted" },
      { id: 2, status: "Normal" },
      { id: 3, status: "Deleted" },
    ],
  });

  const result = await getTrashByProjectId({ projectId: 15, userId: 7 });

  assert.deepEqual(
    result.tasks.map((task) => task.id),
    [1, 3],
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].relationLoadStrategy, "join");
  assert.equal(calls[0].where.id, 15);
  assert.deepEqual(calls[0].include.tasks.where, { deletedAt: { not: null } });
});

test("getTrashByProjectId hides the trash of a deleted project", async () => {
  const { getTrashByProjectId } = loadTrash({
    id: 15,
    status: "Deleted",
    tasks: [{ id: 1, status: "Deleted" }],
  });

  assert.equal(await getTrashByProjectId({ projectId: 15, userId: 7 }), null);
});

test("getTeamById joins team activity for the signed-in viewer", async () => {
  const team = { id: "team-1", team_activity: [{ id: 1 }] };
  const { getTeamById, calls } = loadServerActions(7, team);

  assert.deepEqual(await getTeamById("team-1"), team);
  assert.deepEqual(calls, [
    {
      relationLoadStrategy: "join",
      where: { id: "team-1", userId: 7 },
      include: { team_activity: true },
    },
  ]);
});

test("getTeamById reads nothing without a viewer", async () => {
  const { getTeamById, calls } = loadServerActions(null, { id: "team-1" });

  assert.equal(await getTeamById("team-1"), null);
  assert.deepEqual(calls, []);
});
