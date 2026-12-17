const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { load } = require("./task-route-loader.cjs");

const at = new Date("2026-01-01T00:00:00.000Z");
const readAt = new Date("2026-01-01T09:00:00.000Z");
const hyperAiId = 332;

function inboxHarness({ actorRows }) {
  const calls = { directReply: [], hyperAi: [] };
  const notification = {
    id: 1, taskId: 7, type: "Mentioned", fromAgentId: null, fromUserId: 9,
    directReply: false, createdAt: at,
    task: {
      id: 7, status: "Normal", createdAt: at, updatedAt: at,
      sectionChangedAt: at, lastCommentAt: null, staleNudgedAt: null,
    },
  };
  const prisma = {
    $queryRaw: async (query) => {
      const sql = query?.sql ?? String(query);
      if (sql.includes("AS selected")) return [{ id: 1 }];
      if (sql.includes("BOOL_OR") || sql.includes("GROUP BY n.\"taskId\"")) return actorRows;
      return [];
    },
    notification: {
      findMany: async (args) => {
        if (args.where?.directReply) {
          calls.directReply.push(args);
          return [];
        }
        if (args.where?.userId === hyperAiId) {
          calls.hyperAi.push(args);
          return [];
        }
        if (args.include) return [notification];
        return [];
      },
      groupBy: async () => [],
    },
    task: { findMany: async () => [] },
    taskReadState: { findMany: async () => [{ taskId: 7, lastReadAt: readAt }] },
    userSetting: { findUnique: async () => null },
    agent: { findMany: async () => [] },
    user: { findMany: async () => [] },
  };
  const { default: getAll } = loadModule("src/utils/controllers/notifications/getAll.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => true },
    "@/utils/controllers/tasks/userCommentCounts": { userCommentCountsByTaskId: async () => new Map() },
    "@/utils/helperFunctions/helperFunctions": { getInboxTabs: (rows) => rows },
    "@/utils/controllers/notifications/quietOwnerInbox": { markQuietAgentMentions: async (_db, _id, rows) => rows },
    "@/utils/controllers/notifications/visibleInboxScope": { visibleUserInboxWhere: () => ({}) },
    "@/utils/controllers/notifications/boardAccess": { notificationBoardAccessWhere: () => ({}) },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/utils/controllers/notifications/unreadCommentCounts": { loadUnreadCommentCounts: async () => [] },
  });
  return { getAll, calls };
}

test("human inbox derives direct replies from SQL rows and skips HyperAI invites", async () => {
  const { getAll, calls } = inboxHarness({
    actorRows: [
      { taskId: 7, type: "Mentioned", fromAgentId: null, fromUserId: 9, createdAt: at, hasDirectReply: true },
    ],
  });
  const result = await getAll("2343", {});
  assert.equal(result.status, 200);
  assert.equal(calls.directReply.length, 0);
  assert.equal(calls.hyperAi.length, 0);
  assert.deepEqual(result.json.notifications[0].directReplyTypes, ["Mentioned"]);
  assert.equal(result.json.notifications[0].directReply, true);
});

test("HyperAI invites are scoped to matching task ids", async () => {
  const { getAll, calls } = inboxHarness({
    actorRows: [
      { taskId: 7, type: "Mentioned", fromAgentId: null, fromUserId: hyperAiId, createdAt: at, hasDirectReply: false },
    ],
  });
  const result = await getAll("2343", {});
  assert.equal(result.status, 200);
  assert.equal(calls.hyperAi.length, 1);
  assert.equal(calls.hyperAi[0].where.userId, hyperAiId);
  assert.equal(calls.hyperAi[0].where.fromUserId, 2343);
  assert.deepEqual(calls.hyperAi[0].where.taskId, { in: [7] });
});

test("legacy raw rows without hasDirectReply fall back to direct reply query", async () => {
  const { getAll, calls } = inboxHarness({
    actorRows: [
      { taskId: 7, type: "Mentioned", fromAgentId: null, fromUserId: 9, createdAt: at },
    ],
  });
  const result = await getAll("2343", {});
  assert.equal(result.status, 200);
  assert.equal(calls.directReply.length, 1);
  assert.equal(calls.directReply[0].where.directReply, true);
});

test("archived inbox all-scope SQL excludes deleted project status", async () => {
  const queries = [];
  const prisma = {
    $queryRaw: async (query) => {
      queries.push(query);
      return [];
    },
    notification: { findMany: async () => [] },
  };
  const { GET } = load("src/lib/api/notification-writes/archived-read.ts", {
    "@/lib/auth/agentScope": {
      withAgentScopeRequest: (_request, run) => run(),
      prepareAgentScope: async () => {},
    },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => null },
    "@/lib/prisma": { default: prisma },
    "@/utils/controllers/notifications/getAll": { notificationInboxInclude: () => ({}) },
  });
  const response = await GET({
    headers: new Headers(),
    method: "GET",
    url: "https://app.hypertask.ai/api/notifications/getAllInbox",
    query: { boardScope: "all" },
    json: async () => ({ boardScope: "all" }),
  }, { userId: 17, source: "legacy", needsBridge: true });
  assert.equal(response.status, 200);
  assert.equal(queries.length, 1);
  assert.ok((queries[0]?.sql ?? "").includes(`p.status <> 'Deleted'::"Status"`));
});
