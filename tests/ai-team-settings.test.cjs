const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const OWNER = 10, MEMBER = 20, FLAG = "htpr-7769-ai-team-settings";

function world() {
  const state = {
    flags: new Set(["htpr-7622-ai-settings", FLAG]),
    generation: 0,
    projects: [
      { id: 1, teamId: "t1", title: "Alpha", ownerId: OWNER, status: "Normal", members: [{ userId: MEMBER, role: "Member" }, { userId: 30, role: "Member" }] },
      { id: 2, teamId: "t2", title: "Beta", ownerId: OWNER, status: "Normal", members: [{ userId: MEMBER, role: "Member" }] },
      { id: 3, teamId: "t1", title: "Gamma", ownerId: OWNER, status: "Normal", members: [] },
    ],
    teams: { t1: { title: "One", owner: OWNER, members: [MEMBER, 30] }, t2: { title: "Two", owner: OWNER, members: [MEMBER] } },
    labels: [{ id: "00000000-0000-4000-8000-000000000002", projectId: 2, value: "Other team", tasks: 0 }, { id: "00000000-0000-4000-8000-000000000003", projectId: 3, value: "Other board", tasks: 0 }],
    receipts: [], audits: [], redis: new Map(),
  };
  const person = (userId) => ({ displayName: `User ${userId}`, email: `${userId}@example.com` });
  const boardMatches = (p, w = {}) => (w.id === undefined || p.id === w.id) && (w.teamId === undefined || p.teamId === w.teamId) && (!w.OR || p.ownerId === w.OR[0].ownerId || p.members.some((m) => m.userId === w.OR[0].ownerId));
  const shapeBoard = (p) => ({ ...p, members: p.members.map((m) => ({ ...m, user: person(m.userId) })) });
  const labelMatches = (l, w) => (w.id === undefined || l.id === w.id) && (w.projectId === undefined || l.projectId === w.projectId) && (w.value === undefined || l.value === w.value) && (!w.project || boardMatches(state.projects.find((p) => p.id === l.projectId), w.project));
  const shapeLabel = (l) => l && { ...l, project: { title: state.projects.find((p) => p.id === l.projectId).title } };
  const teamRow = (teamId, userId) => state.teams[teamId]?.members.includes(userId) ? { userId, user: person(userId) } : null;
  const prisma = {
    project: { findFirst: async ({ where }) => { const p = state.projects.find((item) => boardMatches(item, where)); return p ? shapeBoard(p) : null; } },
    label: {
      findFirst: async ({ where }) => shapeLabel(state.labels.find((l) => labelMatches(l, where))) ?? null,
      findMany: async ({ where }) => state.labels.filter((l) => labelMatches(l, where)),
      create: async ({ data }) => { const label = { id: `00000000-0000-4000-8000-00000000010${state.labels.length}`, tasks: 0, ...data }; state.labels.push(label); return label; },
      update: async ({ where, data }) => Object.assign(state.labels.find((l) => l.id === where.id), data),
      deleteMany: async ({ where }) => { const n = state.labels.length; state.labels = state.labels.filter((l) => l.id !== where.id || l.tasks > 0); return { count: n - state.labels.length }; },
    },
    member: { findFirst: async ({ where }) => { const m = state.projects.find((p) => p.id === where.projectId)?.members.find((row) => row.userId === where.userId); return m ? { role: m.role, user: person(m.userId) } : null; } },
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
        return !team || (team.owner !== userId && !team.members.includes(userId)) ? null : { id: teamId, title: team.title, isOwner: team.owner === userId, accessBinding: `${userId}:${state.generation}` };
      },
    },
    "@/utils/controllers/projects/setMemberRole": {
      default: async (_actor, projectId, target, role, expected, receipt, audit) => {
        const member = state.projects.find((p) => p.id === projectId).members.find((m) => m.userId === target);
        if (member.role !== expected) return { status: 409, json: { message: "changed" } };
        member.role = role; state.receipts.push({ ...receipt, tx: true }); state.audits.push({ ...audit, entry: JSON.parse(audit.log), tx: true }); return { status: 200, json: member };
      },
    },
    "@/utils/controllers/teams/leave": {
      leaveTeam: async (teamId, target, _actor, onRemoved) => { state.teams[teamId].members = state.teams[teamId].members.filter((id) => id !== target); await onRemoved({ aiSettingOperation: { create: async ({ data }) => state.receipts.push({ ...data, tx: true }) }, logs: { create: async ({ data }) => state.audits.push({ ...data, entry: JSON.parse(data.log), tx: true }) } }); return { status: 200, json: {} }; },
    },
  };
  return { state, proposals: loadModule("src/lib/ai/settings/proposals.ts", stubs), actions: loadModule("src/lib/ai/settings/actions.ts", stubs) };
}

const scope = { section: "members", projectId: 1 };

test("chat creates a label on the open team's board, applies, undoes, and audits both", async () => {
  const { state, proposals } = world();
  const card = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-label", value: "Bug" });
  assert.deepEqual([card.before, card.after, card.status, card.accessChange, "teamGrant" in card], ["No label", "Bug", "pending", false, false]);
  const key = [...state.redis.keys()].find((entry) => entry.endsWith(card.id));
  const nearlyExpired = JSON.parse(state.redis.get(key));
  nearlyExpired.teamGrant.expiresAt = Date.now() + 5_000;
  state.redis.set(key, JSON.stringify(nearlyExpired));
  assert.equal((await proposals.actOnSettingProposal(OWNER, card.id, "apply", scope)).proposal.status, "applied");
  assert.ok(state.labels.some((l) => l.projectId === 1 && l.value === "Bug"));
  assert.ok(JSON.parse(state.redis.get(key)).teamGrant.expiresAt > Date.now() + 60_000);
  assert.equal((await proposals.actOnSettingProposal(OWNER, card.id, "undo", scope)).proposal.status, "undone");
  assert.ok(!state.labels.some((l) => l.value === "Bug"));
  assert.deepEqual(state.audits.map(({ type, LoggedById, entry }) => [type, LoggedById, entry.action, entry.from, entry.to, entry.teamId, entry.what]), [
    ["Team", OWNER, "apply", "No label", "Bug", "t1", "New label on Alpha"],
    ["Team", OWNER, "undo", "Bug", "No label", "t1", "New label on Alpha"],
  ]);
});

test("a plain member can rename a label but owner-only member and role changes are refused", async () => {
  const { state, proposals } = world();
  const created = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-label", value: "Bug" });
  await proposals.actOnSettingProposal(OWNER, created.id, "apply", scope);
  const labelId = state.labels.find((l) => l.value === "Bug").id;
  const rename = await proposals.createSettingProposal(MEMBER, "s1", scope, { kind: "team-label", labelId, value: "Defect" });
  await proposals.actOnSettingProposal(MEMBER, rename.id, "apply", scope);
  assert.equal(state.labels.find((l) => l.id === labelId).value, "Defect");
  await assert.rejects(proposals.createSettingProposal(MEMBER, "s1", scope, { kind: "team-role", targetUserId: 30, value: "Admin" }), /Only the team owner/);
  await assert.rejects(proposals.createSettingProposal(MEMBER, "s1", scope, { kind: "team-member", targetUserId: 30, value: "Removed" }), /Only the team owner/);
  assert.deepEqual(state.teams.t1.members, [MEMBER, 30]);
});

test("cross-team asks are refused even when the person belongs to the other team", async () => {
  const { proposals } = world();
  await assert.rejects(proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-member", targetUserId: MEMBER, value: "Removed", teamId: "t2" }), /only the team open in Settings/);
  await assert.rejects(proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-label", labelId: "00000000-0000-4000-8000-000000000002", value: "Mine" }), /Label not found on the board open in Settings/);
  await assert.rejects(proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-label", labelId: "00000000-0000-4000-8000-000000000003", value: "Mine" }), /Label not found on the board open in Settings/);
  const card = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-role", targetUserId: MEMBER, value: "Admin" });
  await assert.rejects(proposals.actOnSettingProposal(OWNER, card.id, "apply", { section: "members", projectId: 2 }), /original settings page and board/);
});

test("owner role change and member removal enforce audit, undo, and access-binding rules", async () => {
  const { state, proposals } = world();
  const roleCard = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-role", targetUserId: MEMBER, value: "Admin" });
  assert.deepEqual([roleCard.before, roleCard.after, roleCard.accessChange, roleCard.canUndo], ["Member", "Admin", true, undefined]);
  await proposals.actOnSettingProposal(OWNER, roleCard.id, "apply", scope);
  assert.equal(state.projects[0].members[0].role, "Admin");
  await proposals.actOnSettingProposal(OWNER, roleCard.id, "undo", scope);
  assert.equal(state.projects[0].members[0].role, "Member");
  const removeCard = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-member", targetUserId: 30, value: "Removed" });
  assert.deepEqual([removeCard.before, removeCard.after, removeCard.accessChange, removeCard.canUndo], ["Member", "Removed", true, false]);
  await proposals.actOnSettingProposal(OWNER, removeCard.id, "apply", scope);
  assert.deepEqual(state.teams.t1.members, [MEMBER]);
  await assert.rejects(proposals.actOnSettingProposal(OWNER, removeCard.id, "undo", scope), /Invite them again/);
  assert.ok(state.receipts.every((r) => r.tx));
  assert.deepEqual(state.audits.map(({ entry, tx }) => [entry.who, entry.kind, entry.action, entry.from, entry.to, entry.teamId, tx]), [
    [OWNER, "team-role", "apply", "Member", "Admin", "t1", true],
    [OWNER, "team-role", "undo", "Admin", "Member", "t1", true],
    [OWNER, "team-member", "apply", "Member", "Removed", "t1", true],
  ]);
  const stale = await proposals.createSettingProposal(OWNER, "s1", scope, { kind: "team-role", targetUserId: MEMBER, value: "Admin" });
  state.generation += 1;
  await assert.rejects(proposals.actOnSettingProposal(OWNER, stale.id, "apply", scope), /access to this team changed/);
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
  assert.ok(!state.labels.some((l) => l.value === "Bug") && state.audits.length === 0);
});
