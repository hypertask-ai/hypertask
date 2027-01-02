const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const OWNER = 6;
const ID_ONLY = { id: true };
const receipt = { id: "op-1", userId: OWNER, proposalId: "p-1", action: "apply" };
const plain = (value) => JSON.parse(JSON.stringify(value));

function recorder() {
  const calls = [];
  return {
    record: (name, result) => async (args) => {
      calls.push({ name, args });
      return result;
    },
    names: () => calls.map(({ name }) => name),
    argsOf: (wanted) => calls.filter(({ name }) => name === wanted).map(({ args }) => plain(args)),
  };
}

function teamAreas() {
  const { record, names, argsOf } = recorder();
  const section = { id: 5, section_title: "Doing", ranking: "a", visibility: true };
  const defaultView = { id: "default", board_columns_view: [{ id: 5, visibility: true }] };
  const tx = {
    $queryRaw: async () => [],
    project: { findFirst: async () => ({ project_view: { id: "pv", default_view: defaultView, user_project_views: [] } }) },
    section: { findFirst: async () => section, updateMany: async () => ({ count: 1 }) },
    view: { findFirst: async () => defaultView, create: async () => ({ id: "created" }) },
    user_Project_View: { create: record("link", { id: "link" }) },
    aI_Skill: { updateMany: async () => ({ count: 1 }) },
    team: { update: record("team", { id: "t1" }) },
    teamByokApiKey: { updateManyAndReturn: async () => [{ enabled: true, ciphertext: "cipher" }] },
    aiSettingOperation: { create: record("receipt", { id: receipt.id }) },
    logs: { create: record("audit", { id: 1 }) },
  };
  const { applyTeamArea } = loadModule("src/lib/ai/settings/teamAreas.ts", {
    "@prisma/client": { LogType: { Team: "Team" }, Status: { Normal: "Normal" }, Prisma: {} },
    "@/lib/prisma": { default: { ...tx, $transaction: (write) => write(tx) } },
    "@/lib/flags": stubFlags({ "htpr-9282-team-settings-chat": true }),
    "@/lib/aiProviders": {
      AI_PROVIDERS: [], getAiProviderByByokKey: () => ({ key: "openai" }), isAiProviderKey: () => true, isByokProviderKey: () => true,
      isGdprSafeModeEnabled: () => false, resolveTeamProviderEnabled: (settings, key) => settings[key] !== false,
    },
    "@/utils/controllers/section/viewColumnVisibility": {
      isColumnVisibleInView: () => true,
      applyColumnVisibility: (entries, column, visibility) => entries.map((entry) => entry.id === column.id ? { ...entry, visibility } : entry),
    },
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": { withLockedTeamAiSettings: (_teamId, write) => write(tx, { openai: false }) },
    "@/lib/crypto/byokCipher": {},
    "@/lib/ai/customEndpoint": {},
  });
  const apply = (area, target, expected) => applyTeamArea(
    OWNER, { section: "any", projectId: 15 }, { kind: "team-area", area, target, value: !expected },
    expected, !expected, receipt, undefined, { label: "Setting", value: expected, teamId: "t1" },
  );
  return { apply, names, argsOf };
}

test("provider and key switches read back only ids from the team, receipt and audit writes", async () => {
  for (const area of ["ai-model", "ai-key"]) {
    const h = teamAreas();
    await h.apply(area, "openai", false);
    assert.deepEqual(h.names(), ["team", "receipt", "audit"]);
    assert.deepEqual(h.argsOf("team"), [{ where: { id: "t1" }, data: { aiProviderSettings: { openai: true } }, select: ID_ONLY }]);
    assert.deepEqual(h.argsOf("receipt"), [{ data: receipt, select: ID_ONLY }]);
    const [audit] = h.argsOf("audit");
    assert.deepEqual(audit.select, ID_ONLY);
    assert.equal(audit.data.LoggedById, OWNER);
    assert.equal(JSON.parse(audit.data.log).proposalId, receipt.proposalId);
  }
});

test("a change without an audit row reads back only the receipt id", async () => {
  const h = teamAreas();
  await h.apply("skill", "3", false);
  assert.deepEqual(h.names(), ["receipt"]);
  assert.deepEqual(h.argsOf("receipt"), [{ data: receipt, select: ID_ONLY }]);
});

test("hiding a column in a first personal view reads back only ids from the link and receipt", async () => {
  const h = teamAreas();
  assert.equal((await h.apply("column", "5", true)).viewId, "created");
  assert.deepEqual(h.argsOf("link"), [{
    data: { userId: OWNER, project_view_id: "pv", appliedViewId: null, unsavedViewId: "created" },
    select: ID_ONLY,
  }]);
  assert.deepEqual(h.argsOf("receipt"), [{ data: receipt, select: ID_ONLY }]);
});

test("a confirmed label snapshot reads back only its task key", async () => {
  const { record, argsOf } = recorder();
  const output = loadModule("src/lib/ai/labelClassifierOutput.ts");
  const updatedAt = new Date("2026-12-31T12:00:00Z");
  const task = { title: "Fix invoice", description: "Customer asks", description_: null, updatedAt };
  const definition = { labelId: "bug", prompt: "Broken" };
  const inputHash = output.labelClassificationInputHash(task, definition);
  const tx = {
    $queryRaw: async (parts) => parts.join("").includes('FROM "Label"') ? [{ ai_prompt: "Broken" }] : [{ id: 7 }],
    taskLabel: { findMany: async () => [{ labelId: "bug", label: { id: "bug", value: "Bug" } }] },
    aiLabelClassification: { upsert: record("snapshot", { taskId: 7 }) },
  };
  const { applyAiLabelVerdict } = loadModule("src/lib/ai/labelClassifier.ts", {
    "@/lib/prisma": { default: {
      task: { findFirst: async () => task },
      label: { findMany: async () => [{ id: "bug", ai_prompt: "Broken", value: "Bug" }] },
      $transaction: async (work) => work(tx),
    } },
    "@/lib/net/downloadWithoutBrotli": {},
    "@/app/api/ai/_lib/aiFunding": {},
    "@/app/api/ai/_lib/planAllowancePolicy": {},
    "@/app/api/ai/_lib/byokKeys": {},
    "@/app/api/ai/_lib/planGate": {},
    "@/app/api/ai/_lib/modelProvider": {},
    "@/app/api/ai/_lib/sharedAllowance": {},
    "@/app/api/ai/_lib/allowanceError": {},
    "@/app/api/ai/_lib/taskContent": { convertHtmlToText: (value) => value },
    "@/lib/ai/batch/batchJobs": {},
    "@/lib/ai/labelClassifierBatch": {},
    "@/lib/ai/labelClassifierOutput": output,
    "@/lib/configs/general.config": { generalConfig: { hyperAiId: 100 } },
    "@/lib/realtime/server": {},
    "@/lib/agentWebhooks/outbox": {},
    "@/utils/controllers/activities/createLabelActivity": { default: async () => {} },
    "@vercel/functions": { waitUntil: () => {} },
    ai: {},
  });
  await applyAiLabelVerdict({
    taskId: 7, projectId: 15, definitions: [definition], matchingLabelIds: ["bug"],
    actor: { id: 100, displayName: "HyperAI" }, snapshotAt: updatedAt,
    classificationSnapshot: { inputHash, assigned: true },
  });
  assert.deepEqual(argsOf("snapshot"), [{
    where: { taskId_labelId: { taskId: 7, labelId: "bug" } },
    create: { taskId: 7, labelId: "bug", inputHash, matches: true },
    update: { inputHash, matches: true },
    select: { taskId: true },
  }]);
});
