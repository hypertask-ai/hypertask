const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const at = new Date("2026-01-01T00:00:00.000Z");
const readAt = new Date("2026-01-01T09:00:00.000Z");

test("HTPR-10500: quiet mentions use indexed lateral top-1 when raw queries exist", async () => {
  const { markQuietAgentMentions } = loadModule("src/utils/controllers/notifications/quietOwnerInbox.ts", {});
  const rows = [
    { type: "Mentioned", taskId: 7, fromAgentId: "agent-a", comment: { text: "<p>Question: ok?</p>" }, createdAt: "2026-01-01T00:00:00.000Z" },
    { type: "Mentioned", taskId: 8, fromAgentId: "agent-a", comment: { text: "<p>Question: ok?</p>" }, createdAt: "2026-01-01T10:00:00.000Z" },
  ];
  const calls = { groupBy: 0, raw: [] };
  const groups = [
    { taskId: 7, _max: { createdAt: readAt } },
    { taskId: 8, _max: { createdAt: readAt } },
  ];
  const groupBy = async () => { calls.groupBy += 1; return groups; };
  const shared = { notification: { findMany: async () => [] }, assignees: { findMany: async () => [] } };
  const rawDb = {
    ...shared,
    comment: { groupBy },
    $queryRaw: async (strings, ...values) => {
      calls.raw.push({ sql: strings.join(" ? "), values });
      return [{ taskId: 7, createdAt: readAt }, { taskId: 8, createdAt: readAt.toISOString() }];
    },
  };
  const marked = await markQuietAgentMentions(rawDb, 6, rows);
  assert.equal(calls.groupBy, 0);
  assert.equal(calls.raw.length, 1);
  assert.match(calls.raw[0].sql, /CROSS JOIN LATERAL[\s\S]*ORDER BY c\."createdAt" DESC[\s\S]*LIMIT 1/);
  assert.deepEqual(calls.raw[0].values, [[7, 8], 6]);
  assert.deepEqual(marked.map((row) => row.quietImportant === true), [true, false]);
  const fallback = await markQuietAgentMentions({ ...shared, comment: { groupBy } }, 6, rows);
  assert.equal(calls.groupBy, 1);
  assert.deepEqual(fallback.map((row) => row.quietImportant === true), [true, false]);
});

function inboxHarness({ raw }) {
  const calls = { raw: [], groupBy: 0 };
  const notification = {
    id: 1, taskId: 42, type: "Comment", fromAgentId: null, fromUserId: 9, directReply: false, createdAt: at,
    task: { id: 42, status: "Normal", section: "Todo", createdAt: at, updatedAt: at, sectionChangedAt: at, lastCommentAt: null, staleNudgedAt: null },
  };
  const countGroupBy = async () => { calls.groupBy += 1; return [{ taskId: 42, _count: { _all: 2 } }]; };
  const prisma = {
    notification: {
      findMany: async (args) => (args.select?.id ? [{ id: 1 }] : args.include ? [notification] : []),
      groupBy: countGroupBy,
    },
    comment: { groupBy: countGroupBy },
    taskReadState: { findMany: async () => [{ taskId: 42, lastReadAt: readAt }] },
    task: { findMany: async () => [] },
    userSetting: { findUnique: async () => null },
    agent: { findMany: async () => [] },
    user: { findMany: async () => [] },
  };
  if (raw) prisma.$queryRaw = async (query) => {
    const sql = typeof query?.sql === "string" ? query.sql : String(query);
    const values = Array.isArray(query?.values) ? query.values : [];
    calls.raw.push({ sql, values });
    return [{ taskId: 42, count: 2 }];
  };
  const { default: getAll } = loadModule("src/utils/controllers/notifications/getAll.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": stubFlags({}),
    "@/lib/auth/agentScope": { agentScopeEnforced: () => true },
    "@/utils/controllers/tasks/userCommentCounts": { userCommentCountsByTaskId: async () => new Map() },
    "@/utils/helperFunctions/helperFunctions": { getInboxTabs: (rows) => ({ rows }) },
    "@/utils/controllers/notifications/quietOwnerInbox": { markQuietAgentMentions: async (_db, _id, rows) => rows },
    "@/utils/controllers/notifications/visibleInboxScope": { visibleUserInboxWhere: () => ({}) },
    "@/utils/controllers/notifications/boardAccess": { notificationBoardAccessWhere: () => ({}) },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  });
  return { getAll, calls };
}

test("HTPR-10500: inbox unread counts use indexed lateral unnest when raw queries exist", async () => {
  const harness = inboxHarness({ raw: true });
  const result = await harness.getAll("6", {}, "agent-1", null);
  assert.equal(result.status, 200);
  assert.equal(harness.calls.groupBy, 0);
  const query = harness.calls.raw.find((call) => /unnest\(/.test(call.sql));
  assert.match(query.sql, /unnest\(.*::int\[\], .*::timestamptz\[\]\)[\s\S]*CROSS JOIN LATERAL/);
  assert.equal(query.values[2], 6);
  assert.equal(result.json.notifications.length, 1);
});

test("HTPR-10500: inbox unread counts fall back to groupBy without raw query support", async () => {
  const harness = inboxHarness({ raw: false });
  const result = await harness.getAll("6", {}, "agent-1", null);
  assert.equal(result.status, 200);
  assert.equal(harness.calls.groupBy, 1);
  assert.equal(harness.calls.raw.length, 0);
  assert.equal(result.json.notifications.length, 1);
});
