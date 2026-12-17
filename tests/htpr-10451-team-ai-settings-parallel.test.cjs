const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadModule, root } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

function overlapProbe() {
  let release;
  let started = 0;
  let timer;
  const gate = new Promise((resolve) => { release = resolve; });
  return async (name) => {
    started += 1;
    if (started === 1) timer = setTimeout(release, 250);
    if (started === 2) {
      clearTimeout(timer);
      release();
    }
    await gate;
    return [name, started];
  };
}

function responseRecorder() {
  const state = { status: 0, body: undefined };
  const res = {
    status(value) { state.status = value; return res; },
    json(value) { state.body = value; return res; },
    setHeader() {},
  };
  return { state, res };
}

async function runProviderSettings(canManage) {
  const probe = overlapProbe();
  const results = [];
  const fallback = { openaiOnlyDefaultEnabled: true, hasDirectOpenAiKey: false, hasClaudeRoute: false };
  const route = loadModule("src/pages/api/teams/aiProviderSettings.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/prisma": { default: { user: { findUnique: async () => ({ id: 7 }) } } },
    "@/utils/controllers/teams/getTeamAiSettingsForViewer": { getTeamAiSettingsForViewer: async () => ({ ok: true, settings: {}, canManage, ownerUserId: 99 }) },
    "@/utils/controllers/teams/assertTeamByokAccess": { teamOwnerName: async () => { results.push(await probe("owner")); return "Owner"; } },
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": { updateTeamAiSettingsAtomically: async () => null },
    "@/app/api/ai/_lib/byokKeys": {
      getOpenAiOnlyDefaultContext: canManage
        ? async () => fallback
        : async () => { results.push(await probe("context")); return fallback; },
    },
  });
  const { state, res } = responseRecorder();
  await route.default({ method: "GET", headers: {}, query: { teamId: "team" } }, res);
  return { ...state, results };
}

test("getTeamAiSettingsForViewer joins the team relation", async () => {
  let args;
  const { getTeamAiSettingsForViewer } = loadModule("src/utils/controllers/teams/getTeamAiSettingsForViewer.ts", {
    "@/lib/prisma": { default: { team: { findFirst: async (value) => { args = value; return { aiProviderSettings: {}, googleAccount: { userId: 7 } }; } } } },
    "@/utils/controllers/teams/assertTeamByokAccess": { isTeamOwner: () => true, teamOwnerSelect: { googleAccount: { select: { userId: true } } } },
  });
  const result = await getTeamAiSettingsForViewer(7, undefined, "team");
  assert.equal(result.ok, true);
  assert.equal(args.relationLoadStrategy, "join");
});

test("aiProviderSettings GET overlaps context and owner lookups for members and keeps managers ownerless", async () => {
  const member = await runProviderSettings(false);
  assert.equal(member.status, 200);
  assert.equal(member.body.ownerName, "Owner");
  assert.deepEqual(member.results.map(([, count]) => count), [2, 2]);
  const manager = await runProviderSettings(true);
  assert.equal(manager.status, 200);
  assert.equal(manager.body.ownerName, null);
});

test("aiFeatureModels GET overlaps custom endpoint and default context lookups", async () => {
  const probe = overlapProbe();
  const results = [];
  const route = loadModule("src/pages/api/teams/aiFeatureModels.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 7 }) },
    "@/lib/prisma": { default: { user: { findUnique: async () => ({ id: 7, accountId: "acct" }) } } },
    "@/lib/flags": stubFlags({ "htpr-7939-grok-gemini4-models": false }),
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => true },
    "@/app/api/ai/_lib/byokKeys": {
      resolveTeamCustomEndpoint: async () => { results.push(await probe("endpoint")); return undefined; },
      getAiDefaultModelContext: async () => { results.push(await probe("context")); return { plan: "Pro" }; },
    },
    "@/utils/controllers/teams/getTeamAiSettingsForViewer": { getTeamAiSettingsForViewer: async () => ({ ok: true, settings: {} }) },
    "@/utils/controllers/teams/updateTeamAiSettingsAtomically": { updateTeamAiSettingsAtomically: async () => null },
    "@/utils/controllers/projects/getAllIncludes": {},
  });
  const { state, res } = responseRecorder();
  await route.default({ method: "GET", headers: {}, query: { teamId: "team" } }, res);
  assert.equal(state.status, 200);
  assert.deepEqual(results.map(([, count]) => count), [2, 2]);
});

test("byok default contexts batch independent reads and keep ForcedTeamKeyError handling", () => {
  const source = fs.readFileSync(path.join(root, "src/app/api/ai/_lib/byokKeys.ts"), "utf8");
  const openAiOnly = source.split("export async function getOpenAiOnlyDefaultContext")[1].split("export async function getAiDefaultModelContext")[0];
  const defaultContext = source.split("export async function getAiDefaultModelContext")[1].split("export function resolveAutomaticAiModel")[0];
  assert.match(openAiOnly, /await Promise\.all\(\[/);
  assert.match(openAiOnly, /instanceof ForcedTeamKeyError/);
  assert.match(defaultContext, /await Promise\.all\(\[/);
  assert.ok(defaultContext.split("Promise.all(").length - 1 >= 2);
});
