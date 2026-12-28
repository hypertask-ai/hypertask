const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const tick = () => new Promise((resolve) => setImmediate(resolve));
const scope = { section: "skills", projectId: 15 };
const change = { kind: "team-area", area: "skill", target: "4", value: true };
const proposal = { id: "p1", userId: 6, scope, change, before: false, after: true };

function loadSettings(file, enabled) {
  const calls = { reads: 0, updates: [] };
  const db = {
    aI_Skill: {
      findFirst: async () => { calls.reads += 1; return { name: "Writer", enabled }; },
      updateMany: async (query) => { calls.updates.push(query); return { count: 1 }; },
    },
    $transaction: async (write) => write(db),
  };
  const loaded = loadModule(file, {
    "@prisma/client": { LogType: {}, Status: {}, Prisma: {} },
    "@/lib/prisma": { default: db },
    "@/lib/flags": stubFlags({ "htpr-9282-team-settings-chat": true }),
    "@/lib/aiProviders": {},
    "@/utils/controllers/section/viewColumnVisibility": {},
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": {},
    "@/lib/crypto/byokCipher": {},
    "@/lib/ai/customEndpoint": {},
    "@/lib/themeVisibilityServer": {},
    "@/lib/themePreferences": {},
    "@/utils/controllers/projects/setMemberRole": { default: async () => undefined },
    "@/utils/controllers/notifications/updateNotificationMatrix": {},
    "@/lib/realtime/server": {},
    "./team": {},
  });
  return { calls, ...loaded };
}

test("applying and undoing a team area read its record once and write the change", async () => {
  for (const [undo, stored] of [[false, false], [true, true]]) {
    const { calls, applySettingChange } = loadSettings("src/lib/ai/settings/actions.ts", stored);
    assert.deepEqual(await applySettingChange(proposal, undo), {});
    assert.equal(calls.reads, 1);
    assert.deepEqual(calls.updates, [{ where: { id: 4, userId: 6, projectId: null, enabled: stored }, data: { enabled: !stored } }]);
  }
});

test("a stale or wrong-page team area proposal is refused without writing", async () => {
  const { calls, applySettingChange, SettingChangeRejectedError } = loadSettings("src/lib/ai/settings/actions.ts", true);
  await assert.rejects(applySettingChange(proposal, false), SettingChangeRejectedError);
  assert.equal(calls.reads, 1);
  await assert.rejects(applySettingChange({ ...proposal, scope: { ...scope, section: "webhooks" } }, false), /Open the setting's page/);
  assert.equal(calls.reads, 1);
  assert.deepEqual(calls.updates, []);
});

test("a direct team area apply still reads and rejects stale values", async () => {
  const { calls, applyTeamArea } = loadSettings("src/lib/ai/settings/teamAreas.ts", true);
  await assert.rejects(applyTeamArea(6, scope, change, false, true), /changed since the preview/);
  assert.deepEqual([calls.reads, calls.updates.length], [1, 0]);
  await applyTeamArea(6, scope, change, true, false);
  assert.deepEqual([calls.reads, calls.updates.length], [2, 1]);
});

async function capture(name, payload, answers) {
  const pending = new Map();
  const start = (key) => new Promise((resolve) => { pending.set(key, resolve); });
  const captured = [];
  const analytics = loadModule("src/lib/telemetry/inviteAnalytics.ts", {
    "@prisma/client": { MemberRole: { Member: "Member" } },
    "@/lib/prisma": { default: { project: { findUnique: () => start("project") }, member: { findUnique: () => start("member") } } },
    "./analyticsIntents": {},
    "./activationAnalytics": { isActivationEligible: () => start("eligible") },
    "./analyticsOccurrences": {
      captureAnalyticsOccurrence: async (...args) => { captured.push(args); },
      serverAnalyticsProperties: (userId, teamId, projectId) => ({ userId, teamId, projectId }),
    },
  });
  const done = analytics[name](payload);
  await tick();
  assert.deepEqual([...pending.keys()].sort(), Object.keys(answers).sort());
  for (const [key, resolve] of pending) resolve(answers[key]);
  await done;
  return captured;
}

const occurredAt = "2026-12-28T00:00:00.000Z";
const sent = { invite: { id: "i1", userId: 6, projectId: 15 }, method: "email", inviterUserId: 6, occurredAt };
const joined = { membershipId: 9, userId: 7, projectId: 15, invitationId: null, inviterUserId: null, occurredAt };

test("invite sent overlaps its lookups and skips ineligible users and missing boards", async () => {
  const [args] = await capture("captureInviteSent", sent, { eligible: true, project: { teamId: "t1" } });
  assert.deepEqual(args.slice(0, 2), [6, "invite_sent"]);
  assert.deepEqual([args[3].teamId, args[3].invite_method, args[3].role], ["t1", "email", "Member"]);
  assert.deepEqual(await capture("captureInviteSent", sent, { eligible: false, project: { teamId: "t1" } }), []);
  assert.deepEqual(await capture("captureInviteSent", sent, { eligible: true, project: null }), []);
});

test("member joined overlaps its lookups and skips owners and missing rows", async () => {
  const ready = { eligible: true, project: { teamId: "t1", ownerId: 6 }, member: { role: "Admin", acceptedAt: null } };
  const [args] = await capture("captureMemberJoined", joined, ready);
  assert.deepEqual(args.slice(0, 2), [7, "member_joined"]);
  const properties = await args[3]({ member: { count: async () => 2 } });
  assert.deepEqual([properties.teamId, properties.role, properties.member_count], ["t1", "Admin", 3]);
  for (const miss of [{ eligible: false }, { project: null }, { project: { teamId: "t1", ownerId: 7 } }, { member: null }]) {
    assert.deepEqual(await capture("captureMemberJoined", joined, { ...ready, ...miss }), []);
  }
});
