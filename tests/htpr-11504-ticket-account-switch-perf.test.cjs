const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const VIEWER = 7;
const SLUG = { projectId: 15, uniqueIndex: 99 };
const MOVED = { id: 42, projectId: 16, uniqueIndex: 3 };
const NOW = new Date("2027-01-02T12:00:00Z");
const LATER = new Date("2027-01-03T12:00:00Z");

function harness({ visible = null, live = null, alias = null, destination = null, sessionRows = [] } = {}) {
  const calls = { task: [], alias: [], session: [] };
  const prisma = {
    task: {
      findFirst: async (args) => {
        calls.task.push(args);
        if (args.where.viewer === undefined) return live;
        return args.where.projectId === SLUG.projectId ? visible : destination;
      },
    },
    taskNumberAlias: {
      findUnique: async (args) => {
        calls.alias.push(args);
        return alias;
      },
    },
    betterAuthSession: {
      findMany: async (args) => {
        calls.session.push(args);
        return sessionRows
          .filter((row) => args.where.token.in.includes(row.token) && row.expiresAt > args.where.expiresAt.gt)
          .map(({ userId, token }) => ({ userId, token }));
      },
    },
  };
  const access = loadModule("src/lib/auth/ticketAccountSwitch.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/betterAuth": { auth: {} },
    "@/lib/auth/session": { getSessionSecret: () => "test-session-secret" },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/utils/controllers/taskDetail/load": {
      taskWhere: ({ projectId, uniqueIndex }, viewer) => ({ projectId, uniqueIndex, viewer }),
      parseDetailSlug: () => SLUG,
    },
    "@prisma/client": { Status: { Deleted: "Deleted" } },
  });
  return {
    calls,
    open: () => access.openTicketForAccount(VIEWER, "project-15", "99"),
    siblings: (accounts) => access.siblingSessions(accounts, NOW),
  };
}

const account = (userId, sessionToken) => ({ userId, sessionToken });
const session = (userId, token, expiresAt = LATER) => ({ userId, token, expiresAt });

test("a visible ticket opens without a destination lookup and joins the alias relation", async () => {
  const app = harness({ visible: { id: 9 }, live: { id: 9 }, alias: { task: MOVED }, destination: { id: 42 } });
  assert.deepEqual(await app.open(), { id: 9 });
  assert.equal(app.calls.task.length, 2);
  assert.equal(app.calls.alias.length, 1);
  assert.equal(app.calls.alias[0].relationLoadStrategy, "join");
  assert.deepEqual(app.calls.alias[0].where, { projectId_uniqueIndex: SLUG });
});

for (const [name, state] of [
  ["no alias exists", {}],
  ["the alias has no ticket", { alias: { task: null } }],
  ["a live ticket holds the number", { live: { id: 9 }, alias: { task: MOVED }, destination: { id: 42 } }],
]) {
  test(`a hidden ticket stays closed without a destination lookup when ${name}`, async () => {
    const app = harness(state);
    assert.equal(await app.open(), null);
    assert.equal(app.calls.task.length, 2);
  });
}

for (const [name, destination, expected] of [
  ["opens when the viewer can read the destination", { id: 42 }, { id: 42 }],
  ["stays closed when the viewer cannot read the destination", null, null],
]) {
  test(`a renumbered ticket ${name}`, async () => {
    const app = harness({ alias: { task: MOVED }, destination });
    assert.deepEqual(await app.open(), expected);
    assert.equal(app.calls.task.length, 3);
    assert.deepEqual(app.calls.task[2], {
      where: { projectId: MOVED.projectId, uniqueIndex: MOVED.uniqueIndex, viewer: VIEWER },
      select: { id: true },
    });
  });
}

test("sibling sessions verify in one query, keep input order and use the first valid token per user", async () => {
  const app = harness({
    sessionRows: [session(2, "two"), session(2, "two-later"), session(3, "three"), session(5, "expired", NOW)],
  });
  const verified = await app.siblings([
    account(3, "three"),
    account(2, "stale"),
    account(5, "expired"),
    account(2, "two"),
    account(2, "two-later"),
    account(3, "three"),
  ]);
  assert.deepEqual(verified, [account(3, "three"), account(2, "two")]);
  assert.equal(app.calls.session.length, 1);
  assert.deepEqual(app.calls.session[0], {
    where: { token: { in: ["three", "stale", "expired", "two", "two-later"] }, expiresAt: { gt: NOW } },
    select: { userId: true, token: true },
  });
});

test("a valid token claimed for another user is rejected", async () => {
  const app = harness({ sessionRows: [session(2, "two")] });
  assert.deepEqual(await app.siblings([account(4, "two")]), []);
  assert.deepEqual(await app.siblings([account(4, "two"), account(2, "two")]), [account(2, "two")]);
});

test("sibling sessions skip the query when no candidate is valid", async () => {
  const app = harness({ sessionRows: [session(2, "two")] });
  const invalid = [account(0, "two"), account(-1, "two"), account(1.5, "two"), account(Number.NaN, "two"), account(2, ""), account(2, null)];
  assert.deepEqual(await app.siblings([]), []);
  assert.deepEqual(await app.siblings(invalid), []);
  assert.equal(app.calls.session.length, 0);
});
