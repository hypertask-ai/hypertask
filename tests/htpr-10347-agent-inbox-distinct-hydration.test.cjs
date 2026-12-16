const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const flags = stubFlags({ "htpr-9055-needs-you": false });

function inboxStubs(prisma) {
  return {
    "@/lib/prisma": { default: prisma },
    "@/lib/flags": flags,
    "@/lib/auth/agentScope": { agentScopeEnforced: () => true },
    "@/utils/controllers/notifications/boardAccess": {
      notificationBoardAccessWhere: () => ({ boardAccess: true }),
    },
    "@/utils/controllers/notifications/quietOwnerInbox": {
      markQuietAgentMentions: async (_db, _userId, rows) => rows,
    },
    "@/utils/controllers/tasks/userCommentCounts": {
      userCommentCountsByTaskId: async () => new Map(),
    },
    "@/utils/helperFunctions/helperFunctions": {
      getInboxTabs: (rows) => ({ count: rows.length }),
    },
  };
}

function loadInbox(prisma) {
  return loadModule(
    "src/utils/controllers/notifications/getAll.ts",
    inboxStubs(prisma),
  );
}

function loadAgentInbox(prisma) {
  return loadModule(
    "src/utils/controllers/notifications/getStructuredInboxForAgent.ts",
    {
      ...inboxStubs(prisma),
      "@/utils/controllers/notifications/getAll": {
        notificationInboxInclude: () => ({ task: true }),
      },
    },
  );
}

test("getInboxNotifications for an enforced agent selects ids first then hydrates joined", async () => {
  const calls = [];
  const client = {
    notification: {
      findMany: async (args) => {
        calls.push(args);
        if (!args.include) return [{ id: 11 }, { id: 12 }];
        return [{ id: 11, hydrated: true }, { id: 12, hydrated: true }];
      },
    },
  };
  const { getInboxNotifications, notificationInboxInclude } = loadInbox(client);
  const rows = await getInboxNotifications(6, client, {}, "agent-1");

  assert.equal(calls.length, 2);
  const [first, second] = calls;
  assert.deepEqual(first.select, { id: true });
  assert.deepEqual(first.distinct, ["taskId", "notification_inviteId"]);
  assert.deepEqual(first.orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
  assert.equal(Object.hasOwn(first, "include"), false);
  assert.equal(Object.hasOwn(first, "relationLoadStrategy"), false);
  assert.deepEqual(first.where.AND[0].userId, 6);
  assert.deepEqual(first.where.AND[1], { boardAccess: true });

  assert.deepEqual(second.where.AND[0], { id: { in: [11, 12] } });
  assert.deepEqual(second.where.AND[1], first.where);
  assert.deepEqual(second.include, notificationInboxInclude(6, true));
  assert.deepEqual(second.orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
  assert.equal(second.relationLoadStrategy, "join");
  assert.equal(Object.hasOwn(second, "distinct"), false);
  assert.deepEqual(rows, [{ id: 11, hydrated: true }, { id: 12, hydrated: true }]);
});

test("getInboxNotifications for an enforced agent skips hydration when the id query is empty", async () => {
  const calls = [];
  const client = {
    notification: {
      findMany: async (args) => {
        calls.push(args);
        return [];
      },
    },
  };
  const { getInboxNotifications, notificationInboxInclude } = loadInbox(client);
  const rows = await getInboxNotifications(6, client, {}, "agent-1");

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].select, { id: true });
  assert.deepEqual(calls[0].distinct, ["taskId", "notification_inviteId"]);
  assert.equal(Object.hasOwn(calls[0], "include"), false);
  assert.equal(Object.hasOwn(calls[0], "relationLoadStrategy"), false);
  assert.deepEqual(rows, []);
});

test("getStructuredInboxForAgent selects ids first then hydrates joined", async () => {
  const agentCalls = [];
  const notificationCalls = [];
  const prisma = {
    agent: {
      findFirst: async (args) => {
        agentCalls.push(args);
        return { notificationsToAgent: [{ id: 21 }, { id: 22 }] };
      },
    },
    notification: {
      findMany: async (args) => {
        notificationCalls.push(args);
        return [{ id: 21 }, { id: 22 }];
      },
    },
  };
  const { getStructuredInboxForAgent } = loadAgentInbox(prisma);
  const result = await getStructuredInboxForAgent({ userId: 6, agentId: "agent-1" });

  assert.equal(agentCalls.length, 1);
  const agentArgs = agentCalls[0];
  assert.deepEqual(agentArgs.where, { id: "agent-1", userId: 6, revokedAt: null });
  assert.equal(Array.isArray(agentArgs.select), false);
  assert.ok(agentArgs.include);
  const relation = agentArgs.include.notificationsToAgent;
  assert.deepEqual(relation.select, { id: true });
  assert.deepEqual(relation.distinct, ["taskId", "notification_inviteId"]);
  assert.equal(Object.hasOwn(relation, "include"), false);
  assert.equal(Object.hasOwn(relation, "relationLoadStrategy"), false);
  assert.deepEqual(relation.orderBy, { createdAt: "desc" });

  assert.equal(notificationCalls.length, 1);
  const hydration = notificationCalls[0];
  assert.deepEqual(hydration.where.AND[0], { id: { in: [21, 22] } });
  assert.deepEqual(hydration.where.AND[1], relation.where);
  assert.deepEqual(hydration.include, { task: true });
  assert.deepEqual(hydration.orderBy, { createdAt: "desc" });
  assert.equal(hydration.relationLoadStrategy, "join");
  assert.equal(Object.hasOwn(hydration, "distinct"), false);
  assert.deepEqual(result, {
    ok: true,
    structuredData: { count: 2 },
    notifications: [{ id: 21 }, { id: 22 }],
  });
});

test("getStructuredInboxForAgent skips hydration when no ids are selected", async () => {
  let notificationCalls = 0;
  const prisma = {
    agent: {
      findFirst: async () => ({ notificationsToAgent: [] }),
    },
    notification: {
      findMany: async () => {
        notificationCalls += 1;
        return [];
      },
    },
  };
  const { getStructuredInboxForAgent } = loadAgentInbox(prisma);
  const result = await getStructuredInboxForAgent({ userId: 6, agentId: "agent-1" });

  assert.equal(notificationCalls, 0);
  assert.deepEqual(result, {
    ok: true,
    structuredData: { count: 0 },
    notifications: [],
  });
});

test("getStructuredInboxForAgent returns not_found without hydrating when the agent is missing", async () => {
  let notificationCalls = 0;
  const prisma = {
    agent: {
      findFirst: async () => null,
    },
    notification: {
      findMany: async () => {
        notificationCalls += 1;
        return [];
      },
    },
  };
  const { getStructuredInboxForAgent } = loadAgentInbox(prisma);
  const result = await getStructuredInboxForAgent({ userId: 6, agentId: "agent-1" });

  assert.equal(notificationCalls, 0);
  assert.deepEqual(result, { ok: false, kind: "not_found" });
});
