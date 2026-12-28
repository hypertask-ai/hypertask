const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const OWNER = 6;
const boardRow = { id: 15, team: { id: "t1", aiProviderSettings: { openai: false }, googleAccount: { userId: OWNER } } };
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const change = (area, target) => ({ kind: "team-area", area, target, value: true });
const scope = (section) => ({ section, projectId: 15 });

function harness({ updatedKeys = [{ enabled: true, ciphertext: "cipher" }] } = {}) {
  const calls = { owned: 0, keyReads: 0, keyUpdates: [], teamUpdates: [], updates: [] };
  const updateMany = (model) => async () => { calls.updates.push(model); return { count: 1 }; };
  const db = {
    project: { findFirst: async () => { calls.owned += 1; return boardRow; } },
    team: { update: async ({ where, data }) => { calls.teamUpdates.push([where.id, data.aiProviderSettings]); } },
    teamByokApiKey: {
      findFirst: async () => { calls.keyReads += 1; return { enabled: false, provider: "openai", ciphertext: "cipher" }; },
      updateManyAndReturn: async (query) => { calls.keyUpdates.push(query); return updatedKeys; },
    },
    webhookSubscription: { findFirst: async () => ({ active: false }), updateMany: updateMany("webhook") },
    betterAuthApiKey: { findFirst: async () => ({ name: "Ops", enabled: false }), updateMany: updateMany("token") },
    $transaction: async (write) => write(db),
  };
  return { calls, ...loadAreas(db) };
}

function loadAreas(prisma) {
  return loadModule("src/lib/ai/settings/teamAreas.ts", {
    "@prisma/client": { LogType: {}, Status: {}, Prisma: {} },
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": stubFlags({ "htpr-9282-team-settings-chat": true }),
    "@/lib/aiProviders": {
      AI_PROVIDERS: [{ key: "openai", label: "OpenAI" }],
      getAiProviderByByokKey: () => ({ key: "openai" }),
      isAiProviderKey: () => true,
      isByokProviderKey: () => true,
      isGdprSafeModeEnabled: () => false,
      resolveTeamProviderEnabled: (settings, key) => settings[key] !== false,
    },
    "@/utils/controllers/section/viewColumnVisibility": {},
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": { withLockedTeamAiSettings: async (_teamId, write) => write(prisma, { openai: false }) },
    "@/lib/crypto/byokCipher": {},
    "@/lib/ai/customEndpoint": {},
  });
}

test("each owner-only switch looks up the team owner once and still writes", async () => {
  for (const [section, area, target, wrote] of [
    ["ai-models", "ai-model", "openai", (calls) => calls.teamUpdates.length],
    ["apiKeys", "ai-key", "openai", (calls) => calls.keyUpdates.length],
    ["webhooks", "integration", "hook-1", (calls) => calls.updates.length],
    ["management-keys", "agent-token", "3", (calls) => calls.updates.length],
  ]) {
    const { calls, applyTeamArea } = harness();
    await applyTeamArea(OWNER, scope(section), change(area, target), false, true);
    assert.equal(calls.owned, 1, area);
    assert.equal(wrote(calls), 1, area);
  }
});

test("the public read keeps only the label and value", async () => {
  const { readTeamArea } = harness();
  assert.deepEqual(await readTeamArea(OWNER, scope("apiKeys"), change("ai-key", "openai")), { label: "openai key enabled", value: false });
});

test("enabling a key uses the updated row to enable its provider", async () => {
  const run = async (updatedKeys) => {
    const h = harness({ updatedKeys });
    const result = h.applyTeamArea(OWNER, scope("apiKeys"), change("ai-key", "openai"), false, true);
    return { calls: h.calls, result };
  };
  const saved = await run([{ enabled: true, ciphertext: "cipher" }]);
  await saved.result;
  assert.equal(saved.calls.keyReads, 1);
  assert.deepEqual(saved.calls.keyUpdates[0].where, { teamId: "t1", provider: "openai", enabled: false });
  assert.deepEqual(saved.calls.teamUpdates, [["t1", { openai: true }]]);

  const blank = await run([{ enabled: true, ciphertext: " " }]);
  await blank.result;
  assert.deepEqual(blank.calls.teamUpdates, []);

  const missed = await run([]);
  await assert.rejects(missed.result, /changed since the preview/);
  assert.deepEqual(missed.calls.teamUpdates, []);
});

test("column reads overlap the board check and board refusal wins", async () => {
  const start = (column) => {
    const started = [];
    let releaseBoard;
    const board = new Promise((resolve) => { releaseBoard = resolve; });
    const { readTeamArea } = loadAreas({
      project: { findFirst: ({ select }) => {
        started.push(select.team ? "board" : "view");
        return select.team ? board : Promise.resolve(null);
      } },
      section: { findFirst: async () => { started.push("section"); return column; } },
    });
    return { started, releaseBoard, pending: readTeamArea(OWNER, scope("board-general"), change("column", "5")) };
  };
  const column = { id: 5, section_title: "Doing", visibility: true };
  for (const [row, boardResult, expected] of [
    [column, boardRow, { label: "Doing column visible", value: true }],
    [null, null, /Board not found or access denied/],
    [null, boardRow, /Column not found/],
  ]) {
    const { started, releaseBoard, pending } = start(row);
    await nextTurn();
    assert.deepEqual(started.sort(), ["board", "section", "view"]);
    releaseBoard(boardResult);
    if (expected instanceof RegExp) await assert.rejects(pending, expected);
    else assert.deepEqual(await pending, expected);
  }
});
