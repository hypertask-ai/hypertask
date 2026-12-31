const assert = require("node:assert/strict");
const test = require("node:test");
const { load } = require("./task-route-loader.cjs");

const turn = () => new Promise((resolve) => setImmediate(resolve));
const OLD = 9;
const MOVED = { id: 7, projectId: 15, uniqueIndex: 20 };

function harness({ open = [], live = false, alias = null, sessions = [] } = {}) {
  const calls = { tasks: [], aliases: [], sessions: [], events: [] };
  const read = async (viewer, value) => {
    calls.events.push(`start:${viewer}`);
    await turn();
    calls.events.push(`end:${viewer}`);
    return value;
  };
  const prisma = {
    task: { findFirst: async ({ where }) => {
      if (where.viewer === undefined) return live ? { id: 99 } : null;
      calls.tasks.push(where);
      const visible = open.some(([viewer, index]) => viewer === where.viewer && index === where.uniqueIndex);
      return read(where.viewer, visible ? { id: MOVED.id } : null);
    } },
    taskNumberAlias: { findUnique: async (args) => { calls.aliases.push(args); return alias; } },
    project: { findFirst: async ({ where }) => read(where.viewer, open.some(([viewer]) => viewer === where.viewer) ? { id: 15 } : null) },
    betterAuthSession: { findMany: async (args) => {
      calls.sessions.push(args);
      return sessions.filter((row) => args.where.token.in.includes(row.token));
    } },
  };
  const access = load("src/lib/auth/ticketAccountSwitch.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/betterAuth": { auth: {} },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: (viewer) => ({ viewer }) },
    "@/utils/controllers/taskDetail/load": {
      taskWhere: ({ projectId, uniqueIndex }, viewer) => ({ projectId, uniqueIndex, viewer }),
      parseDetailSlug: ([, index]) => ({ projectId: 15, uniqueIndex: Number(index) }),
    },
    "@prisma/client": { Status: { Deleted: "Deleted" } },
  });
  return { access, calls };
}

const account = (userId, sessionToken) => ({ userId, sessionToken });

for (const [name, options, expected] of [
  ["a visible ticket", { open: [[2, OLD]], live: true, alias: { task: MOVED } }, { id: 7 }],
  ["a number without an alias", {}, null],
  ["a reused number that is hidden", { open: [[2, 20]], live: true, alias: { task: MOVED } }, null],
]) test(`${name} skips the destination lookup`, async () => {
  const { access, calls } = harness(options);
  assert.deepEqual(await access.openTicketForAccount(2, "project-15", String(OLD)), expected);
  assert.deepEqual(calls.tasks, [{ projectId: 15, uniqueIndex: OLD, viewer: 2 }]);
});

test("a moved ticket follows its alias only for an account that can see the destination", async () => {
  const { access, calls } = harness({ open: [[2, 20]], alias: { task: MOVED } });
  assert.deepEqual(await access.openTicketForAccount(2, "project-15", String(OLD)), { id: 7 });
  assert.equal(await access.openTicketForAccount(3, "project-15", String(OLD)), null);
  assert.equal(calls.aliases[0].relationLoadStrategy, "join");
  assert.deepEqual(calls.tasks[1], { projectId: 15, uniqueIndex: 20, viewer: 2 });
  assert.equal(calls.tasks.length, 4);
});

test("sessions verify in one query and keep the first valid session per user in order", async () => {
  const { access, calls } = harness({ sessions: [
    { token: "good3", userId: 3 }, { token: "late2", userId: 2 }, { token: "good2", userId: 2 },
  ] });
  const now = new Date();
  const verified = await access.siblingSessions([
    account(2, "stale"), account(3, "good2"), account(2, "good2"), account(2, "late2"), account(3, "good3"), account(4, "stale"),
  ], now);
  assert.deepEqual(verified, [account(2, "good2"), account(3, "good3")]);
  assert.deepEqual(calls.sessions, [{
    where: { token: { in: ["stale", "good2", "late2", "good3"] }, expiresAt: { gt: now } },
    select: { token: true, userId: true },
  }]);
});

test("accounts without a usable id and token never reach the database", async () => {
  const { access, calls } = harness();
  assert.deepEqual(await access.siblingSessions([account(0, "a"), account(1.5, "b"), account(2, ""), account(3, null)]), []);
  assert.deepEqual(calls.sessions, []);
});

const resolvers = {
  board: (access, accounts) => access.resolveBoardAccountSwitch(1, 15, accounts),
  ticket: (access, accounts) => access.resolveTicketAccountSwitch({
    enabled: true, currentUserId: 1, projectSlug: "project-15", uniqueIndex: String(OLD), accounts,
  }),
};

for (const [kind, resolve] of Object.entries(resolvers)) {
  test(`${kind} sibling checks overlap after the current account is refused`, async () => {
    const { access, calls } = harness({ open: [[3, OLD]] });
    const decision = await resolve(access, [account(1, "t1"), account(2, "t2"), account(3, "t3")]);
    assert.deepEqual(decision, { action: "switch", sessionToken: "t3" });
    assert.deepEqual(calls.events, ["start:1", "end:1", "start:2", "start:3", "end:2", "end:3"]);
  });

  test(`${kind} checks stay put for an allowed account and offer a choice between two siblings`, async () => {
    const siblings = [account(3, "t3"), account(2, "t2")];
    const allowed = harness({ open: [[1, OLD], [2, OLD]] });
    assert.deepEqual(await resolve(allowed.access, siblings), { action: "stay" });
    assert.deepEqual(allowed.calls.events, ["start:1", "end:1"]);
    assert.deepEqual(await resolve(harness({ open: [[2, OLD], [3, OLD]] }).access, siblings), { action: "choose" });
  });
}
