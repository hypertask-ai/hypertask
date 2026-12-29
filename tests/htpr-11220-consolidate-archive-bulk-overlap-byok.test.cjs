const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");
const { HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG } = loadModule("src/lib/flags/keys.ts");

const row = (id, extra = {}) => ({ id, taskId: 42, userId: 985, agentId: null, type: "Comment", status: "Normal", ...extra });

function matches(record, where) {
  return Object.entries(where).every(([key, value]) => {
    if (value && typeof value === "object") {
      if ("in" in value) return value.in.includes(record[key]);
      if ("notIn" in value) return !value.notIn.includes(record[key]);
      if ("not" in value) return record[key] !== value.not;
    }
    return record[key] === value;
  });
}

function archiveHarness(rows, session = { userId: 985 }) {
  const reads = [], accessWrites = [];
  const db = {
    notification: {
      findMany: async (args) => { reads.push(args); return structuredClone(rows.filter((entry) => matches(entry, args.where))); },
      updateMany: async ({ where, data }) => {
        const found = rows.filter((entry) => matches(entry, where));
        found.forEach((entry) => Object.assign(entry, data));
        return { count: found.length };
      },
    },
    $transaction: async (run) => run(db),
  };
  const { POST } = loadModule("src/lib/api/notification-writes/archive-bulk.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/api/task-writes/route": { taskWriteRoute: (options) => async (request) => options.operation(await request.json(), session, request) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => session },
    "@/lib/realtime/server": { socketIdFromHeader: () => null, broadcastInboxChange: async () => {} },
    "@/lib/agents/boardAccessRequests/service": {
      BoardAccessError: class BoardAccessError extends Error {},
      mutateBoardAccessNotification: async (_session, id, taskId, change) => { accessWrites.push([id, taskId, change.status]); },
    },
  });
  const archive = (notificationIds, status = "Archive") => POST({ headers: new Headers(), json: async () => ({ notificationIds, status }) });
  const statusOf = (id) => rows.find((entry) => entry.id === id).status;
  return { archive, reads, accessWrites, statusOf };
}

test("one read classifies access, agent and human notifications", async () => {
  const h = archiveHarness([
    row(1), row(2, { agentId: "agent-1" }), row(3, { taskId: null, type: "AgentBoardAccessRequest" }),
    row(4), row(5, { agentId: "agent-2" }),
  ]);
  const response = await h.archive([{ notificationId: 1, taskId: 42 }, { notificationId: 2, taskId: 42 }, { notificationId: 3 }]);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.archivedCount, 2);
  assert.equal(body.deletedCount, 1);
  assert.deepEqual(h.accessWrites, [[3, null, "Archive"]]);
  assert.deepEqual([1, 2, 4, 5].map(h.statusOf), ["Archive", "Normal", "Archive", "Normal"]);
  assert.equal(h.reads.length, 2);
});

test("restore needs a single notification read", async () => {
  const h = archiveHarness([row(1, { status: "Archive" }), row(2, { status: "Archive" })]);
  assert.equal((await h.archive([{ notificationId: 1, taskId: 42 }], "Normal")).status, 200);
  assert.deepEqual([1, 2].map(h.statusOf), ["Normal", "Archive"]);
  assert.equal(h.reads.length, 1);
});

test("a foreign notification refuses the whole batch before any write", async () => {
  const h = archiveHarness([row(1), row(2, { userId: 7 }), row(3, { taskId: null, type: "AgentBoardAccessRequest" })]);
  const response = await h.archive([{ notificationId: 1, taskId: 42 }, { notificationId: 3 }, { notificationId: 2 }]);
  assert.equal(response.status, 403);
  assert.deepEqual(h.accessWrites, []);
  assert.deepEqual([1, 2, 3].map(h.statusOf), ["Normal", "Normal", "Normal"]);
});

test("agent and CLI sessions still cannot archive access requests", async () => {
  for (const extra of [{ agentId: "agent-1" }, { source: "cli-bearer" }]) {
    const h = archiveHarness([row(3, { taskId: null, type: "AgentBoardAccessRequest" })], { userId: 985, ...extra });
    assert.equal((await h.archive([{ notificationId: 3 }])).status, 403);
    assert.deepEqual(h.accessWrites, []);
  }
});

function forcedKey({ team, key }) {
  const { resolveForcedTeamKey } = loadModule("src/app/api/ai/_lib/byokKeys.ts", {
    ai: {},
    "@/lib/prisma": { default: {
      team: { findUnique: team },
      teamByokApiKey: {
        findFirst: key,
        findUnique: async () => ({ enabled: true, ciphertext: "team-secret", team: { aiProviderSettings: {} } }),
      },
    } },
    "@/lib/flags": stubFlags({ [HTPR_8049_ALWAYS_USE_THIS_KEY_FLAG]: true }),
    "@/lib/crypto/byokCipher": { decryptByokSecret: (value) => value },
    "@/utils/controllers/projects/getAllIncludes": {},
    "@/app/api/ai/_lib/modelProvider": {},
    "@/app/api/ai/_lib/planGate": {},
    "@/app/api/ai/chat/stream/modelFallback": {},
    "@/lib/ai/modelFundingGuard": {},
  });
  return resolveForcedTeamKey({ trustedTeamId: "team-1", userId: 985 });
}

test("forced key lookup starts before team settings resolve", async () => {
  let releaseTeam, markKeyStarted;
  const keyStarted = new Promise((resolve) => { markKeyStarted = resolve; });
  const pending = forcedKey({
    team: () => new Promise((resolve) => { releaseTeam = resolve; }),
    key: async () => { markKeyStarted(); return { provider: "deepseek" }; },
  });
  await keyStarted;
  releaseTeam({ aiProviderSettings: {} });
  assert.deepEqual(await pending, { provider: "deepseek", apiKey: "team-secret" });
});

test("own-key-only teams ignore the forced key read, even when it fails", async () => {
  const team = async () => ({ aiProviderSettings: { ownKeyOnly: true } });
  assert.equal(await forcedKey({ team, key: async () => ({ provider: "deepseek" }) }), null);
  assert.equal(await forcedKey({ team, key: async () => { throw new Error("key read failed"); } }), null);
});

test("lookup failures surface with the team read taking precedence", async () => {
  const key = async () => { throw new Error("key read failed"); };
  await assert.rejects(forcedKey({ team: async () => { throw new Error("team read failed"); }, key }), /team read failed/);
  await assert.rejects(forcedKey({ team: async () => ({ aiProviderSettings: {} }), key }), /key read failed/);
  assert.equal(await forcedKey({ team: async () => null, key: async () => null }), null);
});
