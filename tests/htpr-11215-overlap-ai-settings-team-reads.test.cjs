const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const OWNER = 6, TARGET = 42;
const fail = (message) => async () => { throw new Error(message); };
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function deferredFlag() {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  return { read: () => pending, release };
}

function loadTeam(flag, prisma) {
  return loadModule("src/lib/ai/settings/team.ts", {
    "@prisma/client": { InviteStatus: { Accepted: "Accepted" }, LogType: {}, Status: {} },
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": stubFlags({ "htpr-7769-ai-team-settings": flag }),
    "@/lib/mcp/managementKeyTeamScope": { getManagementKeyTeam: async (_userId, id) => ({ id, title: "One", isOwner: true, accessBinding: "b" }) },
    "@/utils/controllers/projects/setMemberRole": { default: async () => ({ status: 200 }) },
    "@/utils/controllers/teams/leave": { leaveTeam: async () => ({ status: 200 }) },
    "@/lib/realtime/server": { broadcastBoardChange: async () => {} },
  });
}

function loadAreas(flag, prisma) {
  return loadModule("src/lib/ai/settings/teamAreas.ts", {
    "@prisma/client": { LogType: {}, Status: {}, Prisma: {} },
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": stubFlags({ "htpr-9282-team-settings-chat": flag }),
    "@/lib/aiProviders": { AI_PROVIDERS: [{ key: "openai", label: "OpenAI" }], isAiProviderKey: (key) => key === "openai", resolveTeamProviderEnabled: () => true },
    "@/utils/controllers/section/viewColumnVisibility": {},
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": {},
    "@/lib/crypto/byokCipher": {},
    "@/lib/ai/customEndpoint": {},
  });
}

const teamScope = { section: "members", projectId: 15 };
const role = { kind: "team-role", targetUserId: TARGET, value: "Admin" };
const label = { kind: "team-label", value: "Bug" };
const area = (name, target) => ({ kind: "team-area", area: name, target, value: false });
const boardRow = { id: 15, team: { id: "t1", aiProviderSettings: {}, googleAccount: { userId: OWNER } } };
const teamProject = (readBoard) => ({ findFirst: async ({ where }) => where.teamId ? readBoard() : { teamId: "t1" } });
const openBoard = async () => ({ id: 15, title: "Alpha", ownerId: OWNER });

test("each settings read starts before its flag check finishes and returns the same result", async () => {
  const teamPrisma = (started) => ({
    project: { findFirst: async () => { started.push("read"); return { teamId: "t1" }; } },
    member_Team: { findMany: async () => [] }, label: { findMany: async () => [] },
  });
  const areaPrisma = (started) => {
    const read = (row) => async () => { started.push("read"); return row; };
    return { project: { findFirst: read(boardRow) }, userSetting: { findUnique: read({ notification: true }) }, aI_Skill: { findMany: read([]), findFirst: read({ name: "Ship", enabled: true }) } };
  };
  const cases = [
    [loadTeam, teamPrisma, (m) => m.readTeamSettingsPage(OWNER, teamScope), { team: { id: "t1", title: "One", isOwner: true, members: [], boardLabels: [] } }],
    [loadTeam, teamPrisma, async (m) => (await m.issueTeamGrant(OWNER, teamScope, label, 60)).teamId, "t1"],
    [loadAreas, areaPrisma, (m) => m.readTeamAreaPage(OWNER, { section: "skills", projectId: 15 }), { skills: [] }],
    [loadAreas, areaPrisma, (m) => m.readTeamAreaPage(OWNER, { section: "ai-models", projectId: 15 }), { providers: [{ key: "openai", enabled: true }] }],
    [loadAreas, areaPrisma, (m) => m.readTeamArea(OWNER, { section: "notifications" }, area("notification-default", "email")), { label: "Email notifications", value: true }],
    [loadAreas, areaPrisma, (m) => m.readTeamArea(OWNER, { section: "skills", projectId: 15 }, area("skill", "8")), { label: "Ship skill", value: true }],
    [loadAreas, areaPrisma, (m) => m.readTeamArea(OWNER, { section: "ai-models", projectId: 15 }, area("ai-model", "openai")), { label: "OpenAI models", value: true }],
  ];
  for (const [load, prisma, run, expected] of cases) {
    const flag = deferredFlag(), started = [];
    const pending = run(load(flag.read, prisma(started)));
    await nextTurn();
    assert.deepEqual(started, ["read"]);
    flag.release(true);
    assert.deepEqual(await pending, expected);
  }
});

test("a disabled flag wins over failing or missing database reads", async () => {
  for (const prisma of [{}, { project: { findFirst: fail("db down") }, userSetting: { findUnique: fail("db down") }, aI_Skill: { findMany: fail("db down"), findFirst: fail("db down") } }]) {
    const team = loadTeam(false, prisma), areas = loadAreas(false, prisma);
    assert.deepEqual(await team.readTeamSettingsPage(OWNER, teamScope), {});
    for (const scope of [teamScope, { section: "members" }]) await assert.rejects(team.readTeamSettingChange(OWNER, scope, label), /AI team changes are not available for this account/);
    for (const section of ["skills", "board-general"]) assert.equal(await areas.readTeamAreaPage(OWNER, { section, projectId: 15 }), null);
    for (const change of [area("notification-default", "email"), area("notification-default", "push"), area("column", "bad"), area("skill", "8"), area("ai-model", "openai")]) {
      for (const projectId of [15, undefined]) await assert.rejects(areas.readTeamArea(OWNER, { section: "skills", projectId }, change), /not available for your account/);
    }
  }
});

test("role and label lookups overlap the board check and keep its errors first", async () => {
  for (const [change, model, row, expected] of [
    [role, "member", { role: "Member", user: { displayName: "Ann", email: "a@example.test" } }, { label: "Ann — role on Alpha", value: "Member" }],
    [label, "label", null, { label: "New label on Alpha", value: "No label" }],
  ]) {
    let releaseBoard, lookups = 0;
    const board = new Promise((resolve) => { releaseBoard = resolve; });
    const pending = loadTeam(true, { project: teamProject(() => board), [model]: { findFirst: async () => { lookups += 1; return row; } } }).readTeamSettingChange(OWNER, teamScope, change);
    await nextTurn();
    assert.equal(lookups, 1);
    releaseBoard(await openBoard());
    assert.deepEqual(await pending, expected);
    const read = (readBoard, next = change) => loadTeam(true, { project: teamProject(readBoard), [model]: { findFirst: fail("lookup down") } }).readTeamSettingChange(OWNER, teamScope, next);
    await assert.rejects(read(async () => null), /Board not found on the team open in Settings/);
    await assert.rejects(read(openBoard), /lookup down/);
    if (change === role) {
      await assert.rejects(read(async () => ({ id: 15, ownerId: 7 })), /Only the board owner/);
      await assert.rejects(read(openBoard, { ...role, targetUserId: OWNER }), /cannot change your own role/);
    }
  }
});

test("team area checks keep their order when the flag is on", async () => {
  const { readTeamArea } = loadAreas(true, { project: { findFirst: async () => null }, section: { findFirst: async () => null } });
  const scope = { section: "board-general", projectId: 15 };
  await assert.rejects(readTeamArea(OWNER, { section: "board-general" }, area("column", "bad")), /Select a board first/);
  await assert.rejects(readTeamArea(OWNER, scope, area("column", "bad")), /Choose a listed item/);
  await assert.rejects(readTeamArea(OWNER, scope, area("column", "5")), /Board not found or access denied/);
  await assert.rejects(readTeamArea(OWNER, scope, area("notification-default", "push")), /Choose the email notification switch/);
});
