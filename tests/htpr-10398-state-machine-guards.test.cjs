const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

const guards = import("../scripts/check-state-machine-guards.mjs");
const hits = (findings) => findings.map(({ rule, line }) => [rule, line]);

const clean = `
export async function decide(redis, lockKey, token, client, taskId) {
  try {
    await client.notification.updateMany({ where: { userId: 1, taskId, agentId: null }, data: { seen: false } });
    await client.notification.findFirst({ where: { AND: [{ userId: 1 }, { agentId: null }] } });
    await client.task.update({ where: { id: taskId }, data: { status: "Archive", archivedAt: new Date() } });
    await client.task.updateMany({ where: { id: taskId }, data: { status: "Normal", archivedAt: null } });
    await client.reminder.updateMany({ where: { taskId }, data: { status: "Archive" } });
    await redis.del(blockingKey(taskId), cacheKey);
  } finally {
    await releaseRedisLock(redis, lockKey, token);
  }
}
`;

test("clean code passes every guard, even in a reminders folder", async () => {
  const { findViolations } = await guards;
  assert.deepEqual(findViolations(clean, "src/utils/controllers/reminders/clean.ts"), []);
});

test("Wave 1 skill offer lock: a raw redis.del(lockKey) fails and names releaseRedisLock", async () => {
  const { findViolations } = await guards;
  const broken = `export async function decide(redis, lockKey) {
  try {
    await work();
  } finally {
    await redis.del(lockKey).catch(() => undefined);
    await redis.del(LOCK_KEY);
    await redis.del(viewRefreshLockKey(taskId));
    await redis.del(\`seat:lock:\${teamId}\`);
  }
}`;
  const findings = findViolations(broken, "src/lib/ai/skillOffers/store.ts");
  assert.deepEqual(hits(findings), [["raw-lock-del", 5], ["raw-lock-del", 6], ["raw-lock-del", 7], ["raw-lock-del", 8]]);
  assert.match(findings[0].message, /^src\/lib\/ai\/skillOffers\/store\.ts:5: raw-lock-del: .*without checking its token.*Fix: .*releaseRedisLock\(redis, key, token\)/);
});

test("Wave 2 reminder restore: a notification query without agentId: null fails in reminder code only", async () => {
  const { findViolations } = await guards;
  const broken = `const restore = async (reminder, client) => {
  const notifications = await client.notification.findMany({
    where: { userId: reminder.userId, taskId: reminder.taskId, projectId: reminder.projectId },
    orderBy: { createdAt: "desc" },
  });
  await prisma.notification.updateMany({ where: { userId, taskId, status: "Normal" }, data: { status: "Archive", archivedAt: new Date() } });
};`;
  const findings = findViolations(broken, "src/utils/controllers/reminders/invokeReminder.ts");
  assert.deepEqual(hits(findings), [["reminder-notification-agent-scope", 2], ["reminder-notification-agent-scope", 6]]);
  assert.match(findings[0].message, /invokeReminder\.ts:2: reminder-notification-agent-scope: .*agent notifications\. Fix: add agentId: null to the where clause\./);
  assert.deepEqual(findViolations(broken, "src/utils/controllers/notifications/getAll.ts"), []);
});

test("Wave 2 board archive: archiving tasks without archivedAt fails, restores and reminders pass", async () => {
  const { findViolations } = await guards;
  const broken = `export async function archive(projectId, taskId) {
  await prisma.task.updateMany({
    where: { projectId, status: "Normal" },
    data: { status: "Archive" },
  });
  await tx.task
    .update({ where: { id: taskId }, data: { status: Status.Archive, deletedAt: null } });
}`;
  const findings = findViolations(broken, "src/utils/controllers/projects/archiveProject.ts");
  assert.deepEqual(hits(findings), [["task-archive-without-archived-at", 2], ["task-archive-without-archived-at", 6]]);
  assert.match(findings[0].message, /archiveProject\.ts:2: task-archive-without-archived-at: .*without archivedAt\. Fix: set archivedAt: new Date\(\) in the same data object\./);
});

test("current src/ has no violation above the shrink-only baseline", async () => {
  const { scanTree, compareToBaseline } = await guards;
  const baseline = require("../scripts/state-machine-guards-baseline.json");
  const { failures } = compareToBaseline(scanTree(), baseline);
  assert.deepEqual(failures.map((finding) => finding.message), []);
});

test("the baseline lets fixed spots pass, fails new ones, and only shrinks", async () => {
  const { compareToBaseline, baselineGrowth } = await guards;
  const baseline = { "src/a.ts": { "raw-lock-del": 1 } };
  const one = { file: "src/a.ts", line: 3, rule: "raw-lock-del" };
  assert.deepEqual(compareToBaseline([one], baseline), { failures: [], stale: [] });
  assert.equal(compareToBaseline([one, { ...one, line: 9 }], baseline).failures.length, 2);
  assert.equal(compareToBaseline([{ ...one, file: "src/b.ts" }], baseline).failures.length, 1);
  assert.deepEqual(compareToBaseline([], baseline).stale, [{ file: "src/a.ts", rule: "raw-lock-del", allowed: 1, found: 0 }]);
  assert.deepEqual(baselineGrowth(baseline, {}), []);
  assert.deepEqual(baselineGrowth(baseline, { "src/a.ts": { "raw-lock-del": 2 } }), [{ file: "src/a.ts", rule: "raw-lock-del", before: 1, after: 2 }]);
  assert.equal(baselineGrowth(baseline, { "src/b.ts": { "raw-lock-del": 1 } }).length, 1);
});

test("releaseRedisLock deletes only when the token still matches", async () => {
  const { releaseRedisLock } = loadModule("src/lib/redisLock.ts");
  const store = new Map([["lock:a", "mine"]]);
  const redis = {
    async eval(script, numKeys, key, token) {
      assert.match(script, /^if redis\.call\("get", KEYS\[1\]\) == ARGV\[1\] then return redis\.call\("del", KEYS\[1\]\) else return 0 end$/);
      assert.equal(numKeys, 1);
      if (store.get(key) !== token) return 0;
      store.delete(key);
      return 1;
    },
  };
  assert.equal(await releaseRedisLock(redis, "lock:a", "theirs"), false);
  assert.equal(store.get("lock:a"), "mine");
  assert.equal(await releaseRedisLock(redis, "lock:a", "mine"), true);
  assert.equal(store.has("lock:a"), false);
  assert.equal(await releaseRedisLock(redis, "lock:a", "mine"), false);
});
