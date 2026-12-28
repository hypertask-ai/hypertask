const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const fail = (message) => async () => { throw new Error(message); };

function gate() {
  const started = [];
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  const wait = (name, value) => async () => { started.push(name); await opened; return value; };
  const release = async () => {
    for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve));
    const overlapped = [...started].sort();
    open();
    return overlapped;
  };
  return { release, wait };
}

const board = (members) => ({
  id: 15, ownerId: 7, teamId: "team",
  team: { id: "team", googleAccount: { userId: 7 }, ...(members ? { members } : {}) },
});

function memberHarness({ user, project, member, teamMembership } = {}) {
  const created = [];
  const projectQueries = [];
  const tx = {
    member_Team: { findUnique: async () => ({ status: "Accepted" }) },
    member: {
      findFirst: async () => null,
      create: async ({ data }) => { created.push(data); return { id: 90 }; },
    },
  };
  const { addExistingUserToProject } = loadModule("src/utils/controllers/members/addExistingUserToProject.ts", {
    "@/lib/prisma": { default: {
      user: { findUnique: user ?? (async () => ({ id: 8, displayName: "B", email: "b@example.test" })) },
      project: { findFirst: (query) => { projectQueries.push(query); return (project ?? (async () => board([{ id: 3 }])))(); } },
      member: { findFirst: member ?? (async () => null) },
      member_Team: { findFirst: teamMembership ?? fail("separate team membership read") },
      invite: { updateMany: async () => ({ count: 0 }) },
      $transaction: (run) => run(tx),
    } },
    "@/lib/mcp/agents/delegatedAccess": {
      AgentBoardInviteScopeError: class extends Error {},
      assertAgentBoardInviteScope: async () => {},
    },
    "@/lib/telemetry/analyticsIntents": { processAnalyticsIntentSoon: () => {} },
    "@/lib/telemetry/inviteAnalytics": { enqueueMemberJoined: async () => null },
    "@/lib/seatBillingLock": { withTeamSeatBillingLock: (_teamId, run) => run(() => {}) },
    "@/lib/syncSeatBilling": {},
    "@/lib/teamMembership": {},
    "@/utils/controllers/logs/createLog": { default: () => {} },
    "@/utils/controllers/members/updateTrial": { updateTrial: async () => {} },
  });
  return { add: () => addExistingUserToProject(15, 8, 7), created, projectQueries };
}

const added = { ok: true, outcome: "added", member: { id: 90, userId: 8, displayName: "B", email: "b@example.test" } };

test("adding a member starts the user, board and membership reads together", async () => {
  const { release, wait } = gate();
  const h = memberHarness({
    user: wait("user", { id: 8, displayName: "B", email: "b@example.test" }),
    project: wait("project", board([{ id: 3 }])),
    member: wait("member", { id: 44 }),
  });
  const result = h.add();
  assert.deepEqual(await release(), ["member", "project", "user"]);
  assert.deepEqual(await result, { ...added, outcome: "already_member", member: { ...added.member, id: 44 } });
});

test("adding a member reports the first failing check in the original order", async () => {
  const none = async () => null;
  const broken = { project: fail("project down"), member: fail("member down") };
  await assert.rejects(memberHarness({ ...broken, user: fail("user down") }).add(), /user down/);
  assert.deepEqual(await memberHarness({ ...broken, user: none }).add(), { ok: false, status: 404, message: "User not found" });
  await assert.rejects(memberHarness(broken).add(), /project down/);
  assert.deepEqual(await memberHarness({ ...broken, project: none }).add(), { ok: false, status: 404, message: "Project not found" });
  await assert.rejects(memberHarness({ member: broken.member }).add(), /member down/);
  const owner = await memberHarness({ ...broken, project: async () => ({ ...board([]), ownerId: 8 }) }).add();
  assert.deepEqual(owner, { ...added, outcome: "already_member", member: { ...added.member, id: null } });
});

test("team membership joined to the board decides the add without another read", async () => {
  const accepted = memberHarness();
  assert.deepEqual(await accepted.add(), added);
  assert.deepEqual(accepted.created, [{ userId: 8, projectId: 15 }]);
  assert.deepEqual(accepted.projectQueries[0].include.team.include.members.where, { userId: 8, status: "Accepted" });

  const outsider = memberHarness({ project: async () => board([]) });
  assert.equal((await outsider.add()).status, 400);
  assert.deepEqual(outsider.created, []);
});

test("a board read without joined memberships falls back to the membership lookup", async () => {
  const h = memberHarness({ project: async () => board(), teamMembership: async () => ({ id: 3 }) });
  assert.deepEqual(await h.add(), added);
});

function inviteAction({ team = fail("team read"), project = fail("project read") } = {}) {
  const { getTeamInviteUrl } = loadModule("src/lib/serverActions/index.ts", {
    "../prisma": { default: { team: { findUnique: team }, project: { findFirst: project } } },
    "./actionUser": { actionUserIdOrNull: async (userId) => userId },
    "./uploadAttachmentToAICustomInstruction": {},
    "next/headers": {},
    "@/lib/constants/APIRouteConstants": {},
    "@/utils/api/invite/generatePublicInviteController": { getInviteFromProjectId: async (projectId, userId) => `invite:${projectId}:${userId}` },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/teams/getTeamAiSettingsForViewer": {},
  });
  return (teamId = "team") => getTeamInviteUrl(7, teamId);
}

test("the team invite link starts the team and board reads together", async () => {
  const { release, wait } = gate();
  const result = inviteAction({ team: wait("team", { id: "team" }), project: wait("project", { id: 15 }) })();
  assert.deepEqual(await release(), ["project", "team"]);
  assert.deepEqual(await result, { inviteURL: "invite:15:7", projectFirst: { id: 15 } });
});

test("the team invite link keeps team failures ahead of board failures", async () => {
  const team = async () => ({ id: "team" });
  await assert.rejects(inviteAction()(), /team read/);
  assert.equal(await inviteAction({ team: async () => null })(), "Error");
  await assert.rejects(inviteAction({ team })(), /project read/);
  assert.equal(await inviteAction({ team, project: async () => null })(), "Error");
});

test("the team invite link returns before any read when no team is given", async () => {
  const reads = [];
  const read = async () => { reads.push("read"); return null; };
  assert.equal(await inviteAction({ team: read, project: read })(""), "Error");
  assert.deepEqual(reads, []);
});
