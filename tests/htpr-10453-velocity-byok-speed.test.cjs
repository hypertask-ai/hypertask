const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const flagKey = "htpr-7732-baseten-byok";
function velocityHarness() {
  const calls = { project: [], tasks: [] };
  const mod = loadModule("src/utils/controllers/reports/velocityReport.ts", {
    "@/lib/prisma": { default: {
      project: { findFirst: async (arg) => { calls.project.push(arg); return { staleWarnDays: 7, staleHotDays: 3, section: null, owner: { id: 1, displayName: "A", email: "a@b.c" }, members: [] }; } },
      task: { findMany: async (arg) => { calls.tasks.push(arg); return []; } },
      comment: { groupBy: async () => [] },
    } },
    "@/lib/velocity": { buildVelocityReport: () => null, resolveVelocityRange: () => "30d", velocityWindow: () => ({ priorStart: new Date(0), windowStart: new Date(0) }) },
    "@/lib/doneColumns": { doneColumnTitles: () => [], isDoneByName: () => false },
    "@/utils/controllers/projects/getAllIncludes": { ["getProject" + "Where"]: () => ({}) },
  });
  return { mod, calls };
}
test("velocity report joins project and task relations", async () => {
  const { mod, calls } = velocityHarness();
  await mod.loadVelocityReport({ projectId: 15, userId: 985, actingUserId: 985, actingAgentId: null, teamScope: null, rangeKey: "30d" });
  assert.equal(calls.project[0].relationLoadStrategy, "join");
  assert.equal(calls.tasks[0].relationLoadStrategy, "join");
});
function byokHarness({ userFind, teamFind, teamRow, userRow } = {}) {
  const calls = { flags: [], snapshots: [] };
  const route = loadModule("src/pages/api/teams/byokKeys.ts", {
    "@/lib/flags": stubFlags({ [flagKey]: (key, userId) => { calls.flags.push([key, userId]); return true; } }),
    "@/lib/flags/definitions/htpr-7732-baseten-byok": { HTPR_7732_BASETEN_BYOK_FLAG: flagKey },
    "@/lib/flags/definitions/htpr-8049-always-use-this-key": { HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG: "htpr-8049-always-use-this-key" },
    "@/lib/ai/forcedTeamKey": { isOwnKeyOnlySettings: () => false },
    "@/lib/prisma": { default: {
      user: { findUnique: userFind || (async () => userRow === undefined ? { id: 985, accountId: "acct" } : userRow) },
      team: { findUnique: teamFind || (async () => teamRow === undefined ? { googleAccount: { userId: 985 }, googleAccountId: "acct", members: [] } : teamRow) },
    } },
    "@/lib/crypto/byokCipher": { decryptByokSecret: (v) => v, encryptByokSecret: (v) => v },
    "@/lib/crypto/maskByokSecret": { maskByokSecret: (v) => v },
    "@/lib/aiProviders": loadModule("src/lib/aiProviders.ts"),
    "@/utils/controllers/teams/assertTeamByokAccess": { assertUserCanManageTeamByok: async () => ({ ok: true }) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 985 }) },
    "@/lib/freeTier": { isPaidTeam: async () => true },
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": { withLockedTeamAiSettings: async (teamId, fn) => { calls.snapshots.push(teamId); return fn({ teamByokApiKey: { findMany: async () => [] } }, {}); } },
    "@/lib/ai/customEndpoint": {},
  }).default;
  return { calls, get: async (query) => {
    let status, body;
    await route({ method: "GET", headers: {}, query, body: {} }, { status(code) { status = code; return this; }, json(value) { body = value; } });
    return { status, body };
  } };
}
test("BYOK GET overlaps user and team lookups and joins team relations", async () => {
  let releaseUser, releaseTeam, teamArgs;
  const started = [];
  const h = byokHarness({
    userFind: () => { started.push("user"); return new Promise((r) => { releaseUser = r; }); },
    teamFind: (arg) => { started.push("team"); teamArgs = arg; return new Promise((r) => { releaseTeam = r; }); },
  });
  const pending = h.get({ teamId: " team-1 " });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(started, ["user", "team"]);
  assert.equal(teamArgs.relationLoadStrategy, "join");
  assert.equal(teamArgs.where.id, "team-1");
  releaseUser({ id: 985, accountId: "acct" });
  releaseTeam({ googleAccount: { userId: 985 }, googleAccountId: "acct", members: [] });
  assert.equal((await pending).status, 200);
  assert.deepEqual(h.calls.snapshots, ["team-1"]);
  assert.deepEqual(h.calls.flags, [[flagKey, 985]]);
});
test("BYOK GET keeps 401, 400, 404 and 403 precedence before the settings lock", async () => {
  assert.equal((await byokHarness({ userRow: null }).get({ teamId: "team-1" })).status, 401);
  assert.equal((await byokHarness().get({})).status, 400);
  assert.equal((await byokHarness({ teamRow: null }).get({ teamId: "team-1" })).status, 404);
  const h = byokHarness({ teamRow: { googleAccount: { userId: 1 }, googleAccountId: "other", members: [] } });
  assert.equal((await h.get({ teamId: "team-1" })).status, 403);
  assert.deepEqual(h.calls.snapshots, []);
});
