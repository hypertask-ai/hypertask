const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const userId = 985;

function lookup(calls, name, row) {
  return { findFirst: async (query) => { calls.push([name, query]); return row; } };
}

function newUserCheck({ ownedTeam = null, teamMembership = null }) {
  const calls = [];
  const { checkIfUserIsNew } = loadModule("src/lib/serverActions/index.ts", {
    "next/headers": { cookies: async () => "" },
    "@/lib/constants/APIRouteConstants": { taskWriterRoute: "/api/ai/task-writer" },
    "@/utils/api/invite/generatePublicInviteController": {},
    "../prisma": {
      default: {
        team: lookup(calls, "team", ownedTeam),
        member_Team: lookup(calls, "member_Team", teamMembership),
      },
    },
    "./actionUser": { actionUserIdOrNull: async () => userId },
    "@/utils/controllers/teams/getTeamAiSettingsForViewer": {},
    "@/utils/controllers/projects/getAllIncludes": {},
    "./uploadAttachmentToAICustomInstruction": {},
  });
  return { calls, checkIfUserIsNew };
}

function firstWorkspace({ ownedBoard = null, membership = null }) {
  const calls = [];
  const provisioned = [];
  const workspace = { Project: { id: 15 }, Team: { id: "team-1" } };
  const { provisionFirstWorkspace } = loadModule("src/utils/controllers/users/provisionFirstWorkspace.ts", {
    "@/lib/prisma": {
      default: {
        project: lookup(calls, "project", ownedBoard),
        member: lookup(calls, "member", membership),
      },
    },
    "@/utils/controllers/demo/adoptGuestBoards": { adoptGuestBoards: async () => 0 },
    "@/utils/controllers/users/completeOnboardingStep": {
      CompleteOnboardingFirstStepProvisioning: async (...args) => { provisioned.push(args); return workspace; },
    },
  });
  const provision = (options) => provisionFirstWorkspace({ id: userId }, null, "Team", "Board", "Just me", "Owner", options);
  return { calls, provisioned, workspace, provision };
}

for (const [label, rows, expected] of [
  ["no team or membership", {}, true],
  ["an owned team", { ownedTeam: { id: "team-1" } }, false],
  ["a team membership", { teamMembership: { id: 1 } }, false],
]) {
  test(`checkIfUserIsNew returns ${expected} for ${label} from single-row lookups`, async () => {
    const h = newUserCheck(rows);
    assert.equal(await h.checkIfUserIsNew(userId), expected);
    assert.deepEqual(h.calls, [
      ["team", { where: { googleAccount: { userId } }, select: { id: true } }],
      ["member_Team", { where: { userId }, select: { id: true } }],
    ]);
  });
}

for (const [label, rows, creates] of [
  ["creates a workspace for an empty account", {}, true],
  ["skips an account that owns a board", { ownedBoard: { id: 99 } }, false],
  ["skips an account with a board membership", { membership: { id: 1 } }, false],
]) {
  test(`provisionFirstWorkspace onlyIfEmpty ${label} from single-row lookups`, async () => {
    const h = firstWorkspace(rows);
    assert.equal(await h.provision({ onlyIfEmpty: true }), creates ? h.workspace : null);
    assert.equal(h.provisioned.length, creates ? 1 : 0);
    assert.deepEqual(h.calls, [
      ["project", { where: { ownerId: userId }, select: { id: true } }],
      ["member", { where: { userId }, select: { id: true } }],
    ]);
  });
}

test("provisionFirstWorkspace without onlyIfEmpty creates a workspace without lookups", async () => {
  const h = firstWorkspace({ ownedBoard: { id: 99 } });
  assert.equal(await h.provision(), h.workspace);
  assert.deepEqual(h.calls, []);
});
