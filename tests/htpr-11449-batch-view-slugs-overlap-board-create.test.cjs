const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");

const LIMIT_MESSAGE = "Board limit reached";
const TEAM_MESSAGE = "You cannot create boards in this team";
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function slugFixture(storedSlugs) {
  const queries = [];
  const prisma = {
    view: {
      findMany: async args => {
        queries.push(args);
        const [exact, prefixed] = args.where.OR;
        return storedSlugs
          .filter(slug => slug === exact.slug || slug?.startsWith(prefixed.slug.startsWith))
          .map(slug => ({ slug }));
      },
    },
  };
  const { getUniqueSlug } = loadModule("src/utils/controllers/projects/views/viewsHelperAPIfunctions.ts", {
    "@/lib/prisma": { default: prisma },
    "../getAllIncludes": { savedViewBoardAccessWhere: () => ({}) },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": { sanitizeProjectViewBoardFilters: value => value },
  });
  return { getUniqueSlug, queries };
}

for (const [label, stored, expected] of [
  ["a free title keeps its base slug", [], "my-view"],
  ["a longer slug does not take the base slug", ["my-view-2", "my-view-old"], "my-view"],
  ["one collision takes suffix 2", ["my-view"], "my-view-2"],
  ["consecutive collisions take the next suffix", ["my-view", "my-view-2", "my-view-3"], "my-view-4"],
  ["a gap in the suffixes is filled first", ["my-view", "my-view-3", "my-view-old"], "my-view-2"],
]) {
  test(`view slug: ${label} with one narrow query`, async () => {
    const { getUniqueSlug, queries } = slugFixture(stored);
    assert.equal(await getUniqueSlug("project-view", "My View"), expected);
    assert.equal(queries.length, 1);
    assert.deepEqual(queries[0].select, { slug: true });
    assert.equal(queries[0].where.project_view_id, "project-view");
  });
}

test("view slug: a missing title returns null without a query", async () => {
  const { getUniqueSlug, queries } = slugFixture([]);
  assert.equal(await getUniqueSlug("project-view", null), null);
  assert.equal(queries.length, 0);
});

function createFixture() {
  const team = deferred();
  const limit = deferred();
  const started = [];
  const transactions = [];
  const prisma = {
    user: { findUnique: async () => ({ id: 6, accountId: "account" }) },
    team: { findFirst: () => { started.push("team"); return team.promise; } },
    $transaction: async () => { transactions.push("create"); throw new Error("transaction reached"); },
  };
  const create = loadModule("src/utils/controllers/projects/create.ts", {
    "@prisma/client": { LogType: { Board: "Board" }, Status: { Normal: "Normal" } },
    "@/lib/prisma": { default: prisma },
    "@/lib/planLimits": { assertBoardRoom: async () => {}, isPlanLimitReachedError: () => false },
    "@/lib/projectPrefix": { normalizeProjectPrefix: value => value, suggestProjectPrefix: () => "BRD" },
    "@/lib/telemetry/savedWork": { enqueueBoardCreated: async () => "key", processAnalyticsIntentSoon: () => {} },
    "@/models/model": {},
    "@/utils/helperFunctions/Views/ViewsHelperFunctions": {},
    "@/utils/helperFunctions/Views/FilterHelperFunctions": {},
    "../logs/createLog": { default: () => {} },
    "./boardQuota": {
      FREE_BOARD_LIMIT_MESSAGE: LIMIT_MESSAGE,
      isBoardLimitReached: () => { started.push("limit"); return limit.promise; },
    },
  }).default;
  return { run: () => create(6, "Board", "team", "account", "BRD"), team, limit, started, transactions };
}

test("board create starts the team and board limit checks before either resolves", async () => {
  const f = createFixture();
  const pending = f.run();
  await nextTurn();
  assert.deepEqual([...f.started].sort(), ["limit", "team"]);
  f.limit.resolve(true);
  f.team.resolve({ googleAccountId: "account" });
  assert.deepEqual(await pending, { status: 403, json: { message: LIMIT_MESSAGE } });
  assert.equal(f.transactions.length, 0);
});

for (const [label, settleLimit] of [
  ["is reached", limit => limit.resolve(true)],
  ["check fails", limit => limit.reject(new Error("limit lookup failed"))],
]) {
  test(`board create refuses the team first when the board limit ${label}`, async () => {
    const f = createFixture();
    const pending = f.run();
    settleLimit(f.limit);
    await nextTurn();
    f.team.resolve(null);
    assert.deepEqual(await pending, { status: 403, json: { message: TEAM_MESSAGE } });
    assert.equal(f.transactions.length, 0);
  });
}

test("board create reports a team lookup failure ahead of a board limit failure", async () => {
  const f = createFixture();
  const pending = f.run();
  f.limit.reject(new Error("limit lookup failed"));
  await nextTurn();
  f.team.reject(new Error("team lookup failed"));
  assert.deepEqual(await pending, { status: 400, json: { message: "team lookup failed" } });
});

test("board create reports a board limit failure once the team is allowed", async () => {
  const f = createFixture();
  const pending = f.run();
  f.team.resolve({ googleAccountId: "account" });
  f.limit.reject(new Error("limit lookup failed"));
  assert.deepEqual(await pending, { status: 400, json: { message: "limit lookup failed" } });
  assert.equal(f.transactions.length, 0);
});
