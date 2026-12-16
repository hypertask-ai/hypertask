const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise((resolve) => setImmediate(resolve));
const defaultExport = (value) => ({ __esModule: true, default: value });

test("ensureHtpr7038ModelReset fast-paths both completion markers and returns reset when 9019 switches", async () => {
  const started = [];
  const auto = deferred();
  const reset = deferred();
  let fallbackCalls = 0;
  const { ensureHtpr7038ModelReset } = loadModule("src/lib/ai/htpr7038ModelReset.ts", {
    react: { cache: (fn) => fn },
    "@/lib/prisma": defaultExport({
      htpr9019ModelChoiceAutoDone: { findUnique: (args) => { assert.deepEqual(args, { where: { userId: 9 }, select: { userId: true } }); started.push("auto"); return auto.promise; } },
      htpr7038ModelChoiceResetDone: { findUnique: (args) => { assert.deepEqual(args, { where: { userId: 9 }, select: { userId: true } }); started.push("reset"); return reset.promise; } },
    }),
    "@/lib/ai/htpr9019ModelChoiceAuto": { ensureHtpr9019ModelChoiceAuto: async () => { fallbackCalls += 1; return "switched"; } },
  });
  const pending = ensureHtpr7038ModelReset(9);
  await settle();
  assert.deepEqual([...started].sort(), ["auto", "reset"]);
  auto.resolve({ userId: 9 });
  reset.resolve({ userId: 9 });
  assert.equal(await pending, "done");
  assert.equal(fallbackCalls, 0);

  const switching = loadModule("src/lib/ai/htpr7038ModelReset.ts", {
    react: { cache: (fn) => fn },
    "@/lib/prisma": defaultExport({
      htpr9019ModelChoiceAutoDone: { findUnique: async () => null },
      htpr7038ModelChoiceResetDone: { findUnique: async () => ({ userId: 9 }) },
    }),
    "@/lib/ai/htpr9019ModelChoiceAuto": { ensureHtpr9019ModelChoiceAuto: async () => "switched" },
  });
  assert.equal(await switching.ensureHtpr7038ModelReset(9), "reset");
});

for (const [resetResult, expectCached] of [["done", true], ["reset", false]]) {
  test(`fetchUserPreferenceController overlaps reset (${resetResult}) and cache read`, async () => {
    const started = [];
    const resetGate = deferred();
    const cacheGate = deferred();
    let cacheReads = 0;
    let dbReads = 0;
    const controller = loadModule("src/utils/controllers/users/fetch_preferences.ts", {
      "@/lib/ai/htpr7038ModelReset": { ensureHtpr7038ModelReset: () => { started.push("reset"); return resetGate.promise; } },
      "@/lib/redis": { getRedis: async () => ({ get: async (key) => {
        assert.equal(key, "user:9:user-preferences");
        started.push(`cache${++cacheReads}`);
        return cacheReads === 1 ? cacheGate.promise : null;
      }, setex: async () => {} }) },
      "@/lib/prisma": defaultExport({ userSetting: { findUnique: async () => { dbReads += 1; return { playGifs: true }; } } }),
    });
    const pending = controller.fetchUserPreferenceController(9);
    await settle();
    assert.deepEqual([...started].sort(), ["cache1", "reset"]);
    resetGate.resolve(resetResult);
    cacheGate.resolve(JSON.stringify({ playGifs: false }));
    const response = await pending;
    assert.equal(response.status, 200);
    assert.equal(response.res.playGifs, expectCached ? false : true);
    assert.equal(dbReads, expectCached ? 0 : 1);
  });
}

test("getProjectView joins project view relations", async () => {
  let args;
  const getProjectView = loadModule("src/utils/controllers/projects/views/viewsHelperAPIfunctions.ts", {
    "@/lib/prisma": defaultExport({ project_View: { findFirst: async (query) => { args = query; return null; } } }),
    "../getAllIncludes": { savedViewBoardAccessWhere: () => ({ ownerId: 9 }) },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeProjectViewBoardFilters: (value) => value },
  }).default;
  assert.equal(await getProjectView(15, 9), null);
  assert.equal(args.relationLoadStrategy, "join");
  assert.deepEqual(args.where, { projectId: 15, project: { ownerId: 9 } });
});

test("getAllTeamsMinimal selects accountId and overlaps joined member lookup", async (t) => {
  t.mock.method(console, "log", () => {});
  const started = [];
  const calls = {};
  const ownerGate = deferred();
  const participatingGate = deferred();
  const owned = [{ id: "owned" }];
  const joined = { team: { id: "joined" } };
  const getAllTeamsMinimal = loadModule("src/utils/controllers/teams/getAllMinimal.ts", {
    "@/lib/prisma": defaultExport({
      user: { findUnique: (args) => { calls.user = args; started.push("user"); return ownerGate.promise; } },
      member_Team: { findMany: (args) => { calls.member_Team = args; started.push("member_Team"); return participatingGate.promise; } },
      team: { findMany: (args) => { calls.team = args; started.push("team"); return Promise.resolve(owned); } },
    }),
  }).default;
  const pending = getAllTeamsMinimal(9);
  await settle();
  assert.deepEqual([...started].sort(), ["member_Team", "user"]);
  assert.deepEqual(calls.user, { where: { id: 9 }, select: { accountId: true } });
  assert.equal(calls.member_Team.relationLoadStrategy, "join");
  assert.deepEqual(calls.member_Team.where, { userId: 9 });
  ownerGate.resolve({ accountId: "acct" });
  await settle();
  assert.ok(started.includes("team"));
  participatingGate.resolve([joined]);
  assert.deepEqual(await pending, { status: 200, json: [...owned, joined.team] });
  assert.deepEqual(calls.team, { where: { googleAccountId: "acct" } });
});
