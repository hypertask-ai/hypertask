const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const OWNER = 10;
const MEMBER = 20;
const FLAG = "htpr-7769-ai-team-settings";

function world() {
  const state = {
    flags: new Set(["htpr-7622-ai-settings", FLAG]),
    generation: 0,
    projects: [
      { id: 1, teamId: "t1", title: "Alpha", ownerId: OWNER, status: "Normal", members: [{ userId: MEMBER, role: "Member" }, { userId: 30, role: "Member" }] },
      { id: 2, teamId: "t2", title: "Beta", ownerId: OWNER, status: "Normal", members: [{ userId: MEMBER, role: "Member" }] },
    ],
    teams: { t1: { title: "One", owner: OWNER, members: [MEMBER, 30] }, t2: { title: "Two", owner: OWNER, members: [MEMBER] } },
    labels: [{ id: "00000000-0000-4000-8000-000000000002", projectId: 2, value: "Other team", tasks: 0 }],
    receipts: [],
    audits: [],
    redis: new Map(),
  };
  const person = (userId) => ({ displayName: `User ${userId}`, email: `${userId}@example.com` });
  const boardMatches = (project, where = {}) =>
    (where.id === undefined || project.id === where.id) &&
    (where.teamId === undefined || project.teamId === where.teamId) &&
    (!where.OR || project.ownerId === where.OR[0].ownerId || project.members.some((m) => m.userId === where.OR[0].ownerId));
  const shapeBoard = (project) => ({ ...project, members: project.members.map((m) => ({ ...m, user: person(m.userId) })) });
  const labelMatches = (label, where) =>
    (where.id === undefined || label.id === where.id) &&
    (where.projectId === undefined || label.projectId === where.projectId) &&
    (where.value === undefined || label.value === where.value) &&
    (!where.project || boardMatches(state.projects.find((p) => p.id === label.projectId), where.project));
  const shapeLabel = (label) => label && { ...label, project: { title: state.projects.find((p) => p.id === label.projectId).title } };
  const teamRow = (teamId, userId) => state.teams[teamId]?.members.includes(userId) ? { userId, user: person(userId) } : null;
  const prisma = {
    project: { findFirst: async ({ where }) => { const p = state.projects.find((project) => boardMatches(project, where)); return p ? shapeBoard(p) : null; } },
    label: {
      findFirst: async ({ where }) => shapeLabel(state.labels.find((label) => labelMatches(label, where))) ?? null,
      findMany: async ({ where }) => state.labels.filter((label) => labelMatches(label, where)),
      create: async ({ data }) => { const label = { id: `00000000-0000-4000-8000-00000000010${state.labels.length}`, tasks: 0, ...data }; state.labels.push(label); return label; },
      update: async ({ where, data }) => Object.assign(state.labels.find((label) => label.id === where.id), data),
      deleteMany: async ({ where }) => {
        const before = state.labels.length;
        state.labels = state.labels.filter((label) => label.id !== where.id || label.tasks > 0);
        return { count: before - state.labels.length };
      },
    },
    member: {
      findFirst: async ({ where }) => {
        const member = state.projects.find((p) => p.id === where.projectId)?.members.find((m) => m.userId === where.userId);
        return member ? { role: member.role, user: person(member.userId) } : null;
      },
    },
    member_Team: {
      findFirst: async ({ where }) => teamRow(where.teamId, where.userId),
      findMany: async ({ where }) => state.teams[where.teamId].members.map((userId) => teamRow(where.teamId, userId)),
    },
    aiSettingOperation: {
      create: async ({ data }) => { state.receipts.push(data); return data; },
      findFirst: async ({ where }) => state.receipts.find((r) => r.id === where.id) ?? null,
      deleteMany: async () => ({ count: 1 }),
    },
    logs: { create: async ({ data }) => { state.audits.push({ ...data, entry: JSON.parse(data.log) }); return data; } },
    chatSession: { findFirst: async () => ({ id: "s1" }) },
    $transaction: async (work) => typeof work === "function" ? work(prisma) : Promise.all(work),
  };
  const redis = {
    set: async (key, value, ...args) => { if (args.includes("NX") && state.redis.has(key)) return null; state.redis.set(key, value); return "OK"; },
    get: async (key) => state.redis.get(key) ?? null,
    eval: async (_script, _count, key, value) => { if (state.redis.get(key) === value) state.redis.delete(key); return 1; },
  };
  const stubs = {
    "@prisma/client": { InviteStatus: { Accepted: "Accepted" }, LogType: { Team: "Team" }, Status: { Normal: "Normal" } },
    "@/lib/prisma": { default: prisma },
    "@/lib/redis": { getRedis: async () => redis },
    "@/lib/flags": { isFeatureEnabled: async (key) => state.flags.has(key) },
    "@/lib/themeVisibilityServer": { readThemeVisibility: async () => ({ restore: false }) },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
    "@/utils/controllers/notifications/updateNotificationMatrix": { notificationCategories: [], notificationCellValue: () => true, updateNotificationMatrix: async () => {} },
    "@/lib/mcp/managementKeyTeamScope": {
      getManagementKeyTeam: async (userId, teamId) => {
        const team = state.teams[teamId];
        if (!team || (team.owner !== userId && !team.members.includes(userId))) return null;
        return { id: teamId, title: team.title, isOwner: team.owner === userId, accessBinding: `${userId}:${state.generation}` };
      },
    },
    "@/utils/controllers/projects/setMemberRole": {
      default: async (actor, projectId, target, role, expected, receipt) => {
        const member = state.projects.find((p) => p.id === projectId).members.find((m) => m.userId === target);
        if (member.role !== expected) return { status: 409, json: { message: "changed" } };
        member.role = role;
        state.receipts.push(receipt);
        return { status: 200, json: member };
      },
    },
    "@/utils/controllers/teams/leave": {
      leaveTeam: async (teamId, target) => {
        state.teams[teamId].members = state.teams[teamId].members.filter((userId) => userId !== target);
        return { status: 200, json: {} };
      },
    },
  };
  return {
    state,
    proposals: loadModule("src/lib/ai/settings/proposals.ts", stubs),
    actions: loadModule("src/lib/ai/settings/actions.ts", stubs),
  };
}

const scope = { section: "members", projectId: 1 };

test("chat creates a label on the open team's board, applies, undoes, and audits both", async () => {
  const { state, proposals } = world();
  const card = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-label", value: "Bug" });
  assert.deepEqual([card.before, card.after, card.status, card.accessChange], ["No label", "Bug", "pending", false]);
  assert.equal("teamGrant" in card, false);
  const key = [...state.redis.keys()].find((entry) => entry.endsWith(card.id));
  const nearlyExpired = JSON.parse(state.redis.get(key));
  nearlyExpired.teamGrant.expiresAt = Date.now() + 5_000;
  state.redis.set(key, JSON.stringify(nearlyExpired));
  const applied = await proposals.actOnSettingProposal(OWNER, card.id, "apply", scope);
  assert.equal(applied.proposal.status, "applied");
  assert.ok(state.labels.some((label) => label.projectId === 1 && label.value === "Bug"));
  assert.ok(JSON.parse(state.redis.get(key)).teamGrant.expiresAt > Date.now() + 60_000);
  const undone = await proposals.actOnSettingProposal(OWNER, card.id, "undo", scope);
  assert.equal(undone.proposal.status, "undone");
  assert.ok(!state.labels.some((label) => label.value === "Bug"));
  assert.deepEqual(state.audits.map(({ type, LoggedById, entry }) => [type, LoggedById, entry.action, entry.from, entry.to, entry.teamId, entry.what]), [
    ["Team", OWNER, "apply", "No label", "Bug", "t1", "New label on Alpha"],
    ["Team", OWNER, "undo", "Bug", "No label", "t1", "New label on Alpha"],
  ]);
});

test("a plain member can rename a label but owner-only member and role changes are refused", async () => {
  const { state, proposals } = world();
  const created = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-label", value: "Bug" });
  await proposals.actOnSettingProposal(OWNER, created.id, "apply", scope);
  const labelId = state.labels.find((label) => label.value === "Bug").id;
  const rename = await proposals.createSettingProposal(MEMBER, "s1", scope, { kind: "team-label", labelId, value: "Defect" });
  await proposals.actOnSettingProposal(MEMBER, rename.id, "apply", scope);
  assert.equal(state.labels.find((label) => label.id === labelId).value, "Defect");
  await assert.rejects(proposals.createSettingProposal(MEMBER, "s1", scope, { kind: "team-role", targetUserId: 30, value: "Admin" }), /Only the team owner/);
  await assert.rejects(proposals.createSettingProposal(MEMBER, "s1", scope, { kind: "team-member", targetUserId: 30, value: "Removed" }), /Only the team owner/);
  assert.deepEqual(state.teams.t1.members, [MEMBER, 30]);
});

test("cross-team asks are refused even when the person belongs to the other team", async () => {
  const { proposals } = world();
  await assert.rejects(proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-member", targetUserId: MEMBER, value: "Removed", teamId: "t2" }), /only the team open in Settings/);
  await assert.rejects(proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-label", labelId: "00000000-0000-4000-8000-000000000002", value: "Mine" }), /Label not found on the team open in Settings/);
  const card = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-role", targetUserId: MEMBER, value: "Admin" });
  await assert.rejects(proposals.actOnSettingProposal(OWNER, card.id, "apply", { section: "members", projectId: 2 }), /original settings page and board/);
});

test("owner role change shows an access card, applies, undoes, and audits", async () => {
  const { state, proposals } = world();
  const card = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-role", targetUserId: MEMBER, value: "Admin" });
  assert.deepEqual([card.before, card.after, card.accessChange], ["Member", "Admin", true]);
  await proposals.actOnSettingProposal(OWNER, card.id, "apply", scope);
  assert.equal(state.projects[0].members[0].role, "Admin");
  await proposals.actOnSettingProposal(OWNER, card.id, "undo", scope);
  assert.equal(state.projects[0].members[0].role, "Member");
  assert.deepEqual(state.audits.map(({ entry }) => [entry.who, entry.kind, entry.from, entry.to, entry.teamId]), [
    [OWNER, "team-role", "Member", "Admin", "t1"],
    [OWNER, "team-role", "Admin", "Member", "t1"],
  ]);
});

test("member removal applies with an audit row and refuses an in-chat undo", async () => {
  const { state, proposals } = world();
  const card = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-member", targetUserId: 30, value: "Removed" });
  assert.deepEqual([card.before, card.after, card.accessChange], ["Member", "Removed", true]);
  await proposals.actOnSettingProposal(OWNER, card.id, "apply", scope);
  assert.deepEqual(state.teams.t1.members, [MEMBER]);
  await assert.rejects(proposals.actOnSettingProposal(OWNER, card.id, "undo", scope), /Invite them again/);
  assert.deepEqual(state.audits.map(({ entry }) => [entry.action, entry.from, entry.to, entry.teamId]), [["apply", "Member", "Removed", "t1"]]);
});

test("a changed team access binding voids the grant before apply", async () => {
  const { state, proposals } = world();
  const card = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-role", targetUserId: MEMBER, value: "Admin" });
  state.generation += 1;
  await assert.rejects(proposals.actOnSettingProposal(OWNER, card.id, "apply", scope), /access to this team changed/);
  assert.equal(state.projects[0].members[0].role, "Member");
});

test("flag Off refuses every team proposal, apply and read", async () => {
  const { state, proposals, actions } = world();
  const card = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-label", value: "Bug" });
  assert.ok("team" in await actions.readSettingsPage(OWNER, scope));
  state.flags.delete(FLAG);
  await assert.rejects(proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-label", value: "Other" }), /not available/);
  await assert.rejects(proposals.loadSettingProposal(OWNER, card.id), /not available/);
  await assert.rejects(proposals.actOnSettingProposal(OWNER, card.id, "apply", scope), /not available/);
  assert.equal("team" in await actions.readSettingsPage(OWNER, scope), false);
  assert.ok(!state.labels.some((label) => label.value === "Bug"));
  assert.equal(state.audits.length, 0);
});
