const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { NextRequest } = require("next/server");
const { createJiti } = require("jiti");
const { stubModule } = require("./helpers/loadModule.cjs");
const root = path.resolve(__dirname, "..");
const jiti = createJiti(__filename, { interopDefault: true, alias: { "@": path.join(root, "src") } });
const { AUTO_RELEASE_BLOCKED_SECTIONS, autoReleaseEligibilityError, autoReleaseCommentsError, isQaPassEvidence, isQaFailureOrHold } = jiti(path.join(root, "src/lib/flags/autoRelease.ts"));
class FeatureFlagApprovalError extends Error {}
const definition = { key: "htpr-9914-release-test", shippedOn: "2026-12-01", releaseRisk: { risk: "small", reason: "Small change" } };
const task = { id: 900, section: "QA", blockerCommentId: null, waitingOnUserId: null, waitingOnAgentId: null };
const comment = { id: 123, taskId: 900, text: "QA pass: verified live", commentText: null, creatorId: 6, agentId: "runner", agentDisplayName: null,
  createdAt: new Date("2026-12-03T10:00:00Z"), editedAt: null, editedByUserId: null, editedByAgentId: null, task };
const input = { flagKey: definition.key, projectId: 15, uniqueIndex: 9914, task, comment, commentWords: comment.text, laterComments: [], hasLaterFlagChange: false, ownerUserId: 6,
  shippedOn: definition.shippedOn, storedUpdatedAt: new Date("2026-12-02T00:00:00Z") };
const regressions = ["Regression: the mobile flow is broken", "QA found a bug", "Crashes on reload"];
const negated = ["Not a QA pass", "could not be verified live", "QA pass. Could not be verified live.", "Live check did not pass", "never passed live", "unable to verify live"];
const later = (text, overrides = {}) => ({ ...comment, id: 124, text, ...overrides });
for (const risk of ["none", "small"]) test(`eligible ${risk}`, () => {
  assert.equal(autoReleaseEligibilityError({ ...definition, releaseRisk: { risk } }, "OWNER_AND_QA", "EVERYONE"), null);
});
for (const [name, flag, current, target] of [
  ...["money", "access", "data-deletion", "customer-email"].map((highRisk) => [highRisk, { ...definition, releaseRisk: { risk: "small", highRisk } }, "OWNER_AND_QA", "EVERYONE"]),
  ["new", { ...definition, releaseRisk: { risk: "new" } }, "OWNER_AND_QA", "EVERYONE"],
  ["missing classification", {}, "OWNER_AND_QA", "EVERYONE"], ["missing definition", undefined, "OWNER_AND_QA", "EVERYONE"],
  ...["OFF", "OWNER_ONLY", "EVERYONE"].map((mode) => [`from ${mode}`, definition, mode, "EVERYONE"]),
  ...["OFF", "OWNER_ONLY", "OWNER_AND_QA"].map((mode) => [`to ${mode}`, definition, "OWNER_AND_QA", mode]),
]) test(`human-gated ${name}`, () => assert.match(autoReleaseEligibilityError(flag, current, target), /^Human approval required:/));
for (const words of ["QA pass", "QA (PASS)", "Pass: live", "Passed live", "Verified live", "Live check on phone: pass", "Live check passed", "Live checks passed", "Live QA passed", "Live verification passed"]) {
  test(`pass evidence ${words}`, () => { assert.equal(isQaPassEvidence(words), true); assert.equal(isQaFailureOrHold(words), false); });
}
for (const words of ["qa failed", "independent review failed", "fail", "failed", "reopened", "needs changes", "not ready", "blocked: infra", "stays restricted", "stay held", "stays owner + qa", "not correct", "No", "Hold this", ...regressions, "Reverted", "rolled back"]) {
  test(`failure evidence ${words}`, () => { assert.equal(isQaFailureOrHold(words), true); assert.equal(isQaPassEvidence(`${words}. QA pass`), false); });
}
const deploymentOnly = ["Merged and live on production behind Owner + QA.", "Live for you and QA.", "Live for owner + qa."];
for (const words of [...deploymentOnly, "Question: ready? QA pass", "Switch release-test to Everyone. QA pass", "CI green", "", "QA passes"]) {
  test(`not live pass evidence ${words}`, () => assert.equal(isQaPassEvidence(words), false));
}
for (const words of ["pending", "needed", "required", "scheduled", "waiting", "before", "until", "still", "not yet", "todo", "planned", "upcoming", "will check", "will verify", "will run", "will test", "needs qa", "needs check", "needs review", "must pass", "should pass", "scheduled tomorrow", "still needed"]) {
  test(`unfinished QA is not pass evidence: ${words}`, () => assert.equal(isQaPassEvidence(`QA pass ${words}`), false));
}
for (const words of negated) {
  test(`negated pass ${words}`, () => { assert.equal(isQaFailureOrHold(words), true); assert.equal(isQaPassEvidence(words), false); });
}
test("verified live with a no-errors note stays pass evidence", () => {
  const words = "Verified live on production. No errors observed.";
  assert.equal(isQaFailureOrHold(words), false); assert.equal(isQaPassEvidence(words), true);
});
test("custom flags require their exact standalone key in the QA comment", () => {
  for (const flagKey of ["yper4-release-test", "custom.release-test"]) {
    assert.equal(autoReleaseCommentsError({ ...input, flagKey, commentWords: `QA pass: ${flagKey.toUpperCase()}` }), null);
    for (const words of [`QA pass: other-${flagKey}`, `QA pass: ${flagKey}-other`, "QA pass: customXrelease-test"]) {
      assert.match(autoReleaseCommentsError({ ...input, flagKey, commentWords: words }), /flag's own ticket/);
    }
  }
});
test("clean evidence, later agent updates and clear owner yes remain eligible", () => {
  assert.equal(autoReleaseCommentsError(input), null);
  assert.equal(autoReleaseCommentsError({ ...input, laterComments: [later("Progress update"), later("Yes, ship it", { agentId: null })] }), null);
});
for (const section of ["Backlog", "UX needed", "UX Sign-off", "Valentin Review", "Agent Blocked (Infra)"]) {
  test(`blocked section ${section}`, () => {
    assert.equal(AUTO_RELEASE_BLOCKED_SECTIONS.has(section), true);
    assert.match(autoReleaseCommentsError({ ...input, task: { ...task, section } }), /^Human approval required:/);
  });
}
for (const [name, changes] of [
  ["blocker", { task: { ...task, blockerCommentId: 1 } }], ["waiting", { task: { ...task, waitingOnUserId: 6 } }],
  ...["editedAt", "editedByUserId", "editedByAgentId"].map((field) => [field, { comment: { ...comment, [field]: field === "editedAt" ? new Date() : field === "editedByUserId" ? 6 : "runner" } }]),
  ["waiting on agent", { task: { ...task, waitingOnAgentId: "agent-123" } }],
  ["unrelated ticket", { flagKey: "htpr-9000-release-test" }], ["wrong project", { projectId: 16 }],
  ["unmentioned custom flag", { flagKey: "yper4-release-test" }],
  ["not evidence", { commentWords: "CI passed" }], ["superseded", { hasLaterFlagChange: true }],
  ...["No", "Hmm", "Yes, but wait"].map((words) => [`owner ${words}`, { laterComments: [later(words, { agentId: null })] }]),
  ...["QA failed", "Question: release?", "Switch release-test to Everyone", "stays held", ...regressions].map((words) => [words, { laterComments: [later(words)] }]),
]) test(`comments refuse ${name}`, () => assert.match(autoReleaseCommentsError({ ...input, ...changes }), /^Human approval required:/));
test("QA pass comments older than the deployment or the stored flag state are refused", () => {
  const early = { ...comment, createdAt: new Date("2026-11-01T00:00:00Z") };
  assert.match(autoReleaseCommentsError({ ...input, comment: early, storedUpdatedAt: null }), /predates this flag's deployment/);
  assert.match(autoReleaseCommentsError({ ...input, shippedOn: "not-a-date" }), /predates this flag's deployment/);
  assert.match(autoReleaseCommentsError({ ...input, storedUpdatedAt: new Date("2026-12-03T11:00:00Z") }), /predates this flag's latest state/);
  assert.equal(autoReleaseCommentsError({ ...input, comment: { ...comment, createdAt: new Date("2026-12-02T00:00:00Z") } }), null);
});
test("deleted-agent names are not mistaken for human owner comments", () => {
  assert.equal(autoReleaseCommentsError({ ...input, laterComments: [later("Update", { agentId: null, agentDisplayName: "Deleted runner" })] }), null);
});
let state;
const tx = {
  featureFlag: { findUnique: async () => state.stored },
  featureFlagChange: { findFirst: async () => state.laterChange },
  $queryRaw: async () => { state.locked = true; if (state.editOnLock) state.comment.editedByAgentId = "editor"; return state.lockLost ? [] : [{ id: 123 }]; },
  comment: {
    findFirst: async ({ where, select }) => {
      if (!state.access || where.id !== 123 || where.task.projectId !== 15 || where.task.uniqueIndex !== 9914) return null;
      if (!select.id) return { taskId: 900 };
      assert.equal(state.locked, true);
      assert.equal(select.task.select.waitingOnAgentId, true);
      return state.comment.editedAt === null ? state.comment : null;
    },
    findMany: async ({ where }) => state.laterComments.filter((row) => row.taskId === where.taskId &&
      (row.createdAt > where.OR[0].createdAt.gt || (+row.createdAt === +where.OR[1].createdAt && row.id > where.OR[1].id.gt))),
  },
};
stubModule(test, "src/lib/flags/definitions.ts", { FEATURE_FLAG_DEFINITIONS: [definition] });
stubModule(test, "src/lib/flags.ts", {
  FEATURE_FLAG_MODES: ["OFF", "OWNER_ONLY", "OWNER_AND_QA", "EVERYONE"], FEATURE_FLAG_OWNER_USER_ID: 6,
  FeatureFlagApprovalError, FeatureFlagInputError: class extends Error {}, defaultFeatureFlagMode: () => state.defaultMode,
  isFeatureEnabled: async () => true,
  setFeatureFlagMode: async (key, mode, actor, verify) => {
    await verify(tx);
    state.writes.push({ key, mode, actor });
    return { key, mode, lastChange: { oldMode: "OWNER_AND_QA" } };
  },
});
stubModule(test, "src/lib/flags/agentAuthorization.ts", { authorize: async () => ({ user: { id: 6 }, agentId: "runner" }) });
stubModule(test, "src/lib/mcp/agents/readRoleGuard.ts", { requireAgentWriteRole: async () => null });
stubModule(test, "src/lib/mcp/routeWrapper.ts", { wrapMcpRoute: (callback) => callback });
stubModule(test, "src/lib/auth/agentScope.ts", { recordAgentBoardScopeMiss: () => {} });
stubModule(test, "src/utils/controllers/projects/getAllIncludes.ts", { projectContentAccessWhere: () => ({ ownerId: 6 }) });
stubModule(test, "src/lib/mcp/comments/reactionLock.ts", { lockCommentReactions: async () => {} });
stubModule(test, "src/lib/flags/managerLease.ts", {
  MANAGER_GRANT_HEADER: "x-manager-grant", isManagerClassAgentName: () => state.manager,
  requireCurrentManagerGrant: async () => { if (!state.grant) throw new FeatureFlagApprovalError("Manager grant required"); },
});
stubModule(test, "src/lib/prisma.ts", { default: { agent: { findUniqueOrThrow: async () => ({ displayName: "Runner" }) } } });
stubModule(test, "src/lib/realtime/server.ts", { broadcastFeatureFlagsChange: async () => {} });
const { PATCH } = jiti(path.join(root, "src/app/api/mcp/flags/route.ts"));
const url = "https://app.hypertask.ai/detail/project-15/9914#comment-123";
async function patch(body = { key: definition.key, mode: "EVERYONE", qaPass: url }) {
  return PATCH(new NextRequest("https://local.test/api/mcp/flags", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
}
test.beforeEach(() => {
  definition.key = "htpr-9914-release-test";
  definition.releaseRisk = { risk: "small", reason: "Small change" };
  definition.shippedOn = "2026-12-01";
  state = { stored: { mode: "OWNER_AND_QA", updatedAt: new Date("2026-12-02T00:00:00Z") }, defaultMode: "OWNER_AND_QA", comment: structuredClone(comment), laterComments: [], laterChange: null,
    access: true, locked: false, lockLost: false, editOnLock: false, manager: false, grant: true, writes: [] };
});
test("PATCH releases low-risk flag and records QA source", async () => {
  const response = await patch();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).flag.mode, "EVERYONE");
  assert.equal(state.writes.length, 1);
  assert.deepEqual(state.writes[0], { key: definition.key, mode: "EVERYONE", actor: { userId: 6, agentId: "runner", agentName: "Runner", reason: `ai-qa-pass:${url}`, source: "api" } });
});
test("PATCH releases on verified live with a no-errors note", async () => {
  state.comment.text = "Verified live on production. No errors observed.";
  assert.equal((await patch()).status, 200); assert.equal(state.writes.length, 1);
});
test("PATCH uses declared default when flag has no stored row", async () => {
  state.stored = null;
  assert.equal((await patch()).status, 200); assert.equal(state.writes.length, 1);
});
for (const [name, setup] of [
  ...["money", "access", "data-deletion", "customer-email"].map((highRisk) => [highRisk, () => { definition.releaseRisk.highRisk = highRisk; }]),
  ["major new", () => { definition.releaseRisk.risk = "new"; }], ["unclassified", () => { delete definition.releaseRisk; }],
  ...["OFF", "OWNER_ONLY", "EVERYONE"].map((mode) => [mode, () => { state.stored.mode = mode; }]),
  ["Off default", () => { state.stored = null; state.defaultMode = "OFF"; }],
  ["owner comment", () => { state.laterComments = [later("Needs polish", { agentId: null })]; }],
  ["later failure", () => { state.laterComments = [later("QA failed")]; }],
  ["later question", () => { state.laterComments = [later("Question: ready?")]; }],
  ["later switch", () => { state.laterComments = [later("Switch release-test to Everyone")]; }],
  ["later flag change", () => { state.laterChange = { id: 1 }; }],
  ["comment before shippedOn", () => { state.comment.createdAt = new Date("2026-11-01T00:00:00Z"); state.stored.updatedAt = null; }],
  ["comment before stored updatedAt", () => { state.stored.updatedAt = new Date("2026-12-03T11:00:00Z"); }],
  ...regressions.map((words) => [`later ${words}`, () => { state.laterComments = [later(words)]; }]),
  ["edited", () => { state.comment.editedByUserId = 6; }], ["edited during lock", () => { state.editOnLock = true; }],
  ["unrelated ticket", () => { definition.key = "htpr-9000-release-test"; }],
  ["unmentioned non-htpr flag", () => { definition.key = "yper4-release-test"; }],
  ...["QA pass pending", "QA pass scheduled tomorrow", "QA pass still needed"].map((words) => [words, () => { state.comment.text = words; }]),
  ...negated.slice(0, 3).map((words) => [`negated ${words}`, () => { state.comment.text = words; }]),
  ["later could not be verified live", () => { state.laterComments = [later("Could not be verified live")]; }],
  ["waiting on agent", () => { state.comment.task.waitingOnAgentId = "agent-123"; }],
  ["no pass", () => { state.comment.text = "CI green"; }],
  ...deploymentOnly.map((words) => [`deployment-only ${words}`, () => { state.comment.text = words; }]),
  ["blocked section", () => { state.comment.task.section = "Valentin Review"; }],
  ["waiting", () => { state.comment.task.waitingOnUserId = 6; }],
  ["inaccessible", () => { state.access = false; }], ["lost lock", () => { state.lockLost = true; }],
  ["manager grant", () => { state.manager = true; state.grant = false; }],
]) test(`PATCH refuses ${name} without writing`, async () => {
  setup(); assert.equal((await patch()).status, 403); assert.deepEqual(state.writes, []);
});
test("PATCH ignores earlier comments but refuses higher-id equal-time owner comments", async () => {
  state.laterComments = [later("No", { id: 122, agentId: null })];
  assert.equal((await patch()).status, 200);
  state.writes = []; state.laterComments = [later("No", { agentId: null })];
  assert.equal((await patch()).status, 403); assert.deepEqual(state.writes, []);
});
test("PATCH refuses legacy review without writing", async () => {
  assert.equal((await patch({ key: definition.key, mode: "EVERYONE", review: 1 })).status, 403); assert.deepEqual(state.writes, []);
});
for (const qaPass of [null, 1, "bad", url.replace("https:", "http:"), `${url}?extra=1`, url.replace("#comment-123", "")]) {
  test(`PATCH rejects invalid qaPass ${qaPass}`, async () => {
    assert.equal((await patch({ key: definition.key, mode: "EVERYONE", qaPass })).status, 400); assert.deepEqual(state.writes, []);
  });
}
for (const field of ["reason", "review", "failure", "ownerRequest"]) test(`PATCH rejects qaPass plus ${field}`, async () => {
  assert.equal((await patch({ key: definition.key, mode: "EVERYONE", qaPass: url, [field]: "evidence" })).status, 400); assert.deepEqual(state.writes, []);
});
