const assert = require("node:assert/strict");
const path = require("node:path");
const { createHash } = require("node:crypto");
const test = require("node:test");
const { NextRequest, NextResponse } = require("next/server");
const { createJiti } = require("jiti");
const { stubModule: stubCached } = require("./helpers/loadModule.cjs");

const root = path.resolve(__dirname, "..");
function stubModule(relativePath, exports) {
  stubCached({ after() {} }, relativePath, exports);
}

stubModule("src/lib/auth/agentScope.ts", {
  agentScopeEnforced: () => true,
  recordAgentBoardScopeMiss: () => {},
  prepareAgentScope: async () => {},
  withAgentScopeRequest: (_request, run) => run(),
});

let ctx;
let owner;
let limited;
let writes;
let calls;
let broadcasts;
let broadcastFails;
let writeError;
let previousMode;
let approvalComment;
let approvalQueries;
let lockQueries;
let templateQuestionFlagOn;
let commentLockLost;
let ticketComments;
let leadAgent;
let agents, leaseFlagOn, leaseFlagReads;
let candidateLocks;
let editOnCandidateLock;
let undoCommentLocks;
let editOnUndoCommentLock;
let approvalLogs;
let auditLogs;
let latestChange;
let offChange;
let offUndoComment;
let legacyFlagReads;
let legacyFlagsFail;
let storedRole;
const week = 7 * 24 * 60 * 60 * 1000;
const chatLeadIds = [
  "9b0f3a93-5e88-4093-b558-cad1c229bc51",
  "27e94f72-2923-4651-8e2e-fed2a964bea8",
  "789cde5e-cb1a-4311-9607-0e8f1dca15b3",
];
const [FLAG_CHAT_RECORD_AGENT_ID, secondLeadId, flagsLeadId] = chatLeadIds;
const managers = { [FLAG_CHAT_RECORD_AGENT_ID]: "HT Product Lead", [secondLeadId]: "HT Product Lead", [flagsLeadId]: "HT Flags Lead", "bugs-lead": "HT Bugs Lead", "chief-of-staff": "Chief Of Staff" };
const managerSelect = { displayName: true, userId: true, revokedAt: true };
const approvalRequired = "Needs a clear yes from Valentin within 7 days: his thumbs up on the switch question, his own comment on the ticket after exactly one switch question, or HT Product Lead's in-chat record of his exact words. Questions name the switch: Switch <flag-key> to <mode>";
const ambiguousQuestion = "Ambiguous or missing question: Valentin's yes must follow exactly one switch question; ask him to thumbs-up the one he means";
class FeatureFlagInputError extends Error {}
class FeatureFlagApprovalError extends Error {}
const key = "htpr-3533-google-calendar";
const reason = "https://app.hypertask.ai/detail/project-4060/215#comment-123";
const rows = [{ key, mode: "OWNER_AND_QA" }, { key: "legacy-rollout", mode: "OFF" }];
stubModule("src/lib/mcp/auth.ts", {
  checkMcpRateLimit: async () => { calls.push("rate-limit"); return limited; },
  validateMcpAuth: async (_request, options) => {
    calls.push("auth");
    assert.deepEqual(options, { deferManagementPermissionCheck: true });
    return ctx;
  },
});
stubModule("src/lib/flags.ts", {
  FEATURE_FLAG_OWNER_USER_ID: 6,
  FEATURE_FLAG_MODES: ["OWNER_ONLY", "OWNER_AND_QA", "EVERYONE", "OFF"],
  FeatureFlagInputError,
  FeatureFlagApprovalError,
  defaultFeatureFlagMode: () => "OWNER_AND_QA",
  isFeatureEnabled: async (flagKey, userId) => {
    if (flagKey === "yper4-801-manager-lease-flag-switch") { leaseFlagReads++; return leaseFlagOn; }
    legacyFlagReads++;
    if (legacyFlagsFail) throw new Error("legacy flag unavailable");
    assert.equal(userId, 6);
    assert.equal(flagKey, "htpr-8339-template-switch-question");
    return templateQuestionFlagOn;
  },
  isFeatureFlagOwnerUserId: async (userId) => { calls.push("owner"); return owner && userId === 6; },
  listFeatureFlagModes: async (options) => { calls.push("list"); assert.deepEqual(options, { includeTicketTitles: true, includeLastChange: true, principal: { userId: ctx.user.id, agentId: ctx.agentId, teamScope: ctx.teamScope } }); return rows; },
  setFeatureFlagMode: async (...args) => {
    if (writeError) throw writeError;
    assert.equal(typeof args[3], "function");
    await args[3](tx);
    calls.push("write");
    writes.push(args.slice(0, 3));
    return {
      key: args[0], mode: args[1],
      lastChange: previousMode === undefined ? null : { oldMode: previousMode, newMode: args[1], actorName: "Runner 3", reason: args[2].reason, createdAt: new Date() },
    };
  },
});
function matches(row, where) {
  return Object.entries(where).every(([field, value]) => {
    if (field === "OR") return value.some((part) => matches(row, part));
    if (field === "AND") return value.every((part) => matches(row, part));
    if (value instanceof Date) return row[field].getTime() === value.getTime();
    if (value && typeof value === "object") {
      return Object.entries(value).every(([operator, operand]) => {
        if (operator === "in") return operand.includes(row[field]);
        if (operator === "gt") return row[field] > operand;
        if (operator === "gte") return row[field] >= operand;
        if (operator === "lt") return row[field] < operand;
        throw new Error(`Unexpected filter ${operator}`);
      });
    }
    return row[field] === value;
  });
}
function commentsMatching(query) {
  const rows = [approvalComment, ...ticketComments].filter((row) => row && matches(row, query.where));
  const order = Array.isArray(query.orderBy) ? query.orderBy : [query.orderBy];
  return rows.sort((a, b) => {
    for (const part of order) {
      for (const [field, direction] of Object.entries(part)) {
        const difference = a[field] > b[field] ? 1 : a[field] < b[field] ? -1 : 0;
        if (difference) return direction === "desc" ? -difference : difference;
      }
    }
    return 0;
  });
}
const tx = {
  $executeRaw: async () => { calls.push("advisory-lock"); },
  featureFlag: { findUnique: async () => ({ mode: previousMode }) },
  featureFlagChange: { findFirst: async (query) => {
    if (query.where.newMode !== "OFF") return latestChange;
    assert.equal(query.where.key, key);
    assert.deepEqual(query.orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
    assert.deepEqual(query.select, { agentId: true });
    return offChange;
  } },
  logs: { create: async ({ data }) => { auditLogs.push(JSON.parse(data.log)); } },
  $queryRaw: async (strings, commentId, taskId, projectId) => {
    const sql = strings.join("?");
    if (sql === 'SELECT id FROM "Comment" WHERE id = ? ORDER BY id FOR UPDATE') {
      candidateLocks.push(commentId);
      if (editOnCandidateLock) editOnCandidateLock(commentId);
      return ticketComments.filter((row) => row.id === commentId).map(({ id }) => ({ id }));
    }
    if (sql === 'SELECT id FROM "Comment" WHERE id = ? FOR UPDATE') {
      undoCommentLocks.push(commentId);
      assert.equal(taskId, undefined);
      assert.equal(projectId, undefined);
      if (editOnUndoCommentLock) editOnUndoCommentLock(commentId);
      return offUndoComment && offUndoComment.id === commentId ? [{ id: commentId }] : [];
    }
    const commentLock = lockQueries.length % 2 === 0;
    assert.equal(sql, commentLock
      ? 'SELECT c.id FROM "Comment" c JOIN "Task" t ON t.id = c."taskId" WHERE c.id = ? AND t.id = ? AND t."projectId" = ? FOR UPDATE'
      : 'SELECT id FROM "Reaction" WHERE "commentId" = ? FOR UPDATE');
    assert.equal(commentId, 123);
    assert.equal(taskId, commentLock ? 900 : undefined);
    assert.equal(projectId, commentLock ? 4060 : undefined);
    lockQueries.push({ sql, commentId });
    calls.push(commentLock ? "comment-lock" : "reaction-lock");
    return approvalComment && !(commentLock && commentLockLost) ? [{ id: commentId }] : [];
  },
  agent: {
    findUnique: async (query) => {
      assert.deepEqual(query.select, managerSelect);
      return agents[query.where.id] ?? null;
    },
  },
  comment: {
    findMany: async (query) => commentsMatching(query),
    findFirst: async (query) => {
      if (query.where.taskId !== undefined) return commentsMatching(query)[0] ?? null;
      if (query.select.id === undefined && query.select.agentId === true) {
        assert.equal(query.where.id, 123);
        assert.equal(query.where.agentId, offChange && offChange.agentId);
        assert.equal(query.where.editedAt, null);
        assert.equal(query.where.editedByUserId, null);
        assert.equal(query.where.editedByAgentId, null);
        assert.deepEqual({ ...query.where.task, project: undefined }, { projectId: 4060, uniqueIndex: 215, status: { not: "Deleted" }, project: undefined });
        if (offUndoComment && offUndoComment.id === query.where.id
          && offUndoComment.editedAt != null && query.where.editedAt === null) return null;
        if (offUndoComment && offUndoComment.editedByUserId != null && query.where.editedByUserId === null) return null;
        if (offUndoComment && offUndoComment.editedByAgentId != null && query.where.editedByAgentId === null) return null;
        return offUndoComment && offUndoComment.id === query.where.id ? offUndoComment : null;
      }
      if (query.select.taskId && !query.select.id) return approvalComment && approvalComment.id === query.where.id && approvalComment.task.projectId === query.where.task.projectId && approvalComment.task.uniqueIndex === query.where.task.uniqueIndex && approvalComment.task.status !== "Deleted" ? { taskId: 900 } : null;
      assert.deepEqual(calls.slice(-2), ["comment-lock", "reaction-lock"]);
      assert.equal(lockQueries.length, 2 * (approvalQueries.length + 1));
      calls.push("approval");
      approvalQueries.push(query);
      const reaction = query.select.reactions.where;
      assert.deepEqual(query.select.reactions.select, { createdAt: true });
      assert.deepEqual(query.select.reactions.orderBy, { createdAt: "desc" });
      assert.equal(query.select.reactions.take, 1);
      assert.deepEqual({ ...query.select, reactions: undefined }, {
        id: true, text: true, commentText: true, creatorId: true, agentId: true,
        agentDisplayName: true, editedAt: true, editedByUserId: true, editedByAgentId: true,
        createdAt: true, taskId: true, reactions: undefined,
      });
      assert.equal(query.where.id, 123);
      assert.equal(query.where.editedAt, null);
      assert.deepEqual({ ...query.where.task, project: undefined }, { projectId: 4060, uniqueIndex: 215, status: { not: "Deleted" }, project: undefined });
      assert.deepEqual(query.where.task.project, { OR: [{ members: { some: { agentId: ctx.agentId, status: "Accepted", agent: { userId: 6, revokedAt: null } } } }] });
      assert.deepEqual({ ...reaction, createdAt: undefined }, {
        userId: 6, agentId: null, agentDisplayName: null, isDeleted: false,
        unified: { startsWith: "1f44d" }, createdAt: undefined,
      });
      assert.ok(reaction.createdAt.gte instanceof Date);
      assert.ok(Math.abs(Date.now() - reaction.createdAt.gte - week) < 1000);
      if (!approvalComment || approvalComment.id !== query.where.id
        || (query.where.editedAt === null && approvalComment.editedAt !== null)
        || approvalComment.task.projectId !== query.where.task.projectId
        || approvalComment.task.uniqueIndex !== query.where.task.uniqueIndex
        || approvalComment.task.status === query.where.task.status.not) return null;
      const reactions = approvalComment.reactions.filter(row => row.userId === reaction.userId
        && row.agentId === reaction.agentId && row.agentDisplayName === reaction.agentDisplayName
        && row.isDeleted === reaction.isDeleted && row.unified.startsWith(reaction.unified.startsWith)
        && row.createdAt >= reaction.createdAt.gte)
        .sort((a, b) => b.createdAt - a.createdAt).slice(0, 1)
        .map(({ createdAt }) => ({ createdAt }));
      return { ...approvalComment, reactions };
    },
  },
};
stubModule("src/lib/prisma.ts", {
  default: {
    agent: {
      findUnique: async (query) => {
        assert.deepEqual(query, { where: { id: ctx.agentId }, select: { permissions: true } });
        calls.push("role-lookup");
        return { permissions: { role: storedRole } };
      },
      findUniqueOrThrow: async (query) => {
        assert.deepEqual(query, { where: { id: ctx.agentId }, select: managerSelect });
        calls.push("agent");
        assert.ok(agents[ctx.agentId], `unknown caller ${ctx.agentId}`);
        return agents[ctx.agentId];
      },
    },
  },
});
stubModule("src/lib/realtime/server.ts", {
  broadcastFeatureFlagsChange: async () => {
    broadcasts++;
    if (broadcastFails) throw new Error("broadcast unavailable");
  },
});
const jiti = createJiti(__filename, { interopDefault: true, alias: { "@": path.join(root, "src") } });
const { GET, PATCH } = jiti(path.join(root, "src/app/api/mcp/flags/route.ts"));
function request(method = "GET", body, query = "", contentType = "application/json") {
  return new NextRequest(`https://app.hypertask.ai/api/mcp/flags${query}`, {
    method,
    headers: { authorization: "Bearer test-credential", "content-type": contentType },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}
async function result(response) {
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const body = await response.json();
  if (response.status < 400) return { status: response.status, body };
  const { type, title, status, detail, instance, success, code, ...legacy } = body;
  assert.deepEqual([type, status, detail, success], ["about:blank", response.status, legacy.message ?? legacy.error ?? title, false]);
  const derived = ["bad_request", "unauthorized", "forbidden", "internal_error"].includes(code);
  return { status, body: derived ? legacy : { ...legacy, code } };
}
test.beforeEach((t) => {
  approvalLogs = []; auditLogs = []; latestChange = null; offChange = null; offUndoComment = null; legacyFlagReads = 0; legacyFlagsFail = false; storedRole = "write";
  t.mock.method(console, "info", (...args) => approvalLogs.push(args));
  ticketComments = []; candidateLocks = []; editOnCandidateLock = null;
  undoCommentLocks = []; editOnUndoCommentLock = null;
  leaseFlagOn = false; leaseFlagReads = 0;
  agents = Object.fromEntries(Object.entries({ ...managers, "runner-3": "Runner 3", impostor: "Runner 9" })
    .map(([id, displayName]) => [id, { displayName, userId: 6, revokedAt: null }]));
  leadAgent = agents[FLAG_CHAT_RECORD_AGENT_ID];
  ctx = { user: { id: 6, email: "valentin.yeo@gmail.com" }, agentId: "runner-3", agentRole: "write" };
  owner = true; limited = null; writes = []; calls = []; broadcasts = 0;
  broadcastFails = false; writeError = null; previousMode = "OWNER_AND_QA";
  approvalQueries = []; lockQueries = []; commentLockLost = false;
  templateQuestionFlagOn = false;
  approvalComment = {
    id: 123, taskId: 900, creatorId: 6, agentId: "runner-3", agentDisplayName: null,
    createdAt: new Date(), editedByUserId: null, editedByAgentId: null,
    task: { projectId: 4060, uniqueIndex: 215, status: "Normal" },
    commentText: `Question: Switch ${key} to Off?`, text: null, editedAt: null,
    reactions: [{ userId: 6, agentId: null, agentDisplayName: null, unified: "1f44d", isDeleted: false, createdAt: new Date() }],
  };
});

for (const method of ["GET", "PATCH"]) {
  const execute = method === "GET" ? GET : PATCH;
  test(`${method} returns 401 without auth and never reads flags`, async () => {
    ctx = null;
    const response = await execute(request(method, method === "PATCH" ? { key, mode: "OFF", reason } : undefined));
    assert.deepEqual(await result(response), { status: 401, body: { error: "Unauthorized" } });
    assert.deepEqual(calls, ["rate-limit", "auth"]);
    assert.equal(writes.length, 0);
  });
  for (const rejected of ["plain user", "management key", "non-owner agent", "mismatched owner identity"]) {
    test(`${method} refuses ${rejected}`, async () => {
      if (rejected === "plain user") ctx.agentId = null;
      if (rejected === "management key") ctx.management = { keyId: "htmk_test", permissions: {} };
      if (rejected === "non-owner agent") ctx.user.id = 7;
      if (rejected === "mismatched owner identity") owner = false;
      assert.equal((await result(await execute(request(method)))).status, 403);
      assert.equal(calls.includes("list"), false);
      assert.equal(calls.includes("agent"), false);
      assert.equal(writes.length, 0);
    });
  }
  test(`${method} checks rate limit before authentication`, async () => {
    limited = NextResponse.json({ error: "Too many requests" }, { status: 429 });
    assert.equal((await result(await execute(request(method)))).status, 429);
    assert.deepEqual(calls, ["rate-limit"]);
  });
}

test("GET returns all flags or a single flag and 404 for an unknown key", async () => {
  assert.deepEqual(await result(await GET(request())), { status: 200, body: { flags: rows } });
  assert.deepEqual(await result(await GET(request("GET", undefined, `?key=${key}`))), { status: 200, body: { flag: rows[0] } });
  assert.equal((await result(await GET(request("GET", undefined, "?key=missing")))).status, 404);
});

for (const badReason of [
  "https://app.hypertask.ai/detail/project-4060/215",
  "https://app.hypertask.ai/page/approval#comment-123",
  "https://evil.test/detail/project-4060/215#comment-123",
  "https://app.hypertask.ai.evil.test/detail/project-4060/215#comment-123",
  "https://app.hypertask.ai@evil.test/detail/project-4060/215#comment-123",
  `${reason}junk`, `${reason}?extra=1`, `${reason}/extra`, `${reason}#extra`,
  "https://app.hypertask.ai/detail/project-4060/215?extra=1#comment-123",
  "https://app.hypertask.ai/detail/project-4060/215#comment-0",
  "https://app.hypertask.ai/detail/project-4060/215#comment-1000000000",
  undefined, null, "", "not a URL", "http://app.hypertask.ai/detail/project-4060/215", "https://evil.test/detail/approval", "https://app.hypertask.ai.evil.test/page/approval", "https://app.hypertask.ai@evil.test/page/approval", "https://app.hypertask.ai/admin/flags", "https://app.hypertask.ai/page/approval", "https://app.hypertask.ai/detail/project-4060/215/extra", "https://app.hypertask.ai/detail/project-4060/2147483648", "https://app.hypertask.ai/detail/../admin/flags", "https://app.hypertask.ai/page/" + "a".repeat(500)]) {
  test(`PATCH rejects invalid reason ${JSON.stringify(badReason)}`, async () => {
    assert.deepEqual(await result(await PATCH(request("PATCH", { key, mode: "OFF", reason: badReason }))), {
      status: 400, body: { error: "Reason must link to the approved ticket comment (#comment-<id>)" },
    });
    assert.equal(writes.length, 0);
    assert.equal(approvalQueries.length, 0);
    assert.equal(calls.includes("agent"), false);
  });
}
for (const body of [null, [], { key, reason }, { key, mode: "off", reason }, { key: 123, mode: "OFF", reason }]) {
  test(`PATCH rejects invalid body ${JSON.stringify(body)}`, async () => {
    assert.equal((await result(await PATCH(request("PATCH", JSON.stringify(body))))).status, 400);
    assert.equal(writes.length, 0);
  });
}

test("PATCH enforces JSON, malformed JSON and the admin body limit", async () => {
  assert.equal((await result(await PATCH(request("PATCH", "{}", "", "text/plain")))).status, 415);
  assert.equal((await result(await PATCH(request("PATCH", "{")))).status, 400);
  assert.equal((await result(await PATCH(request("PATCH", " ".repeat(4097))))).status, 413);
  assert.equal(writes.length, 0);
});

test("PATCH passes the authenticated actor, returns previous mode and broadcasts", async () => {
  const response = await result(await PATCH(request("PATCH", { key, mode: "OFF", reason, userId: 7, agentName: "Fake" })));
  assert.equal(response.status, 200);
  assert.equal(response.body.flag.mode, "OFF");
  assert.equal(response.body.previousMode, "OWNER_AND_QA");
  assert.deepEqual(writes, [[key, "OFF", { userId: 6, agentId: "runner-3", agentName: "Runner 3", reason, source: "api" }]]);
  assert.equal(broadcasts, 1);
  assert.deepEqual(calls, ["rate-limit", "auth", "owner", "agent", "advisory-lock", "comment-lock", "reaction-lock", "approval", "write"]);
});

test("PATCH handles an unstored default or unchanged mode", async () => {
  previousMode = null;
  const changed = await result(await PATCH(request("PATCH", { key, mode: "OFF", reason })));
  assert.equal(changed.status, 200);
  assert.equal(changed.body.previousMode, "OWNER_AND_QA");
  previousMode = undefined;
  const unchanged = await result(await PATCH(request("PATCH", { key, mode: "OFF", reason })));
  assert.equal(unchanged.body.previousMode, "OFF");
});

test("PATCH returns input errors and tolerates a failed realtime broadcast", async (t) => {
  t.mock.method(console, "warn", () => {});
  writeError = new FeatureFlagInputError("Unknown feature flag");
  assert.deepEqual(await result(await PATCH(request("PATCH", { key, mode: "OFF", reason }))), { status: 400, body: { error: "Unknown feature flag" } });
  assert.equal(broadcasts, 0);
  writeError = null; broadcastFails = true;
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OFF", reason })))).status, 200);
});

test("PATCH hides internal errors", async (t) => {
  t.mock.method(console, "error", () => {});
  writeError = new Error("database unavailable");
  assert.deepEqual(await result(await PATCH(request("PATCH", { key, mode: "OFF", reason }))), { status: 500, body: { error: "Unable to update feature flag" } });
});

for (const [mode, label] of [["OFF", "Off"], ["EVERYONE", "Everyone"], ["OWNER_AND_QA", "Owner + QA"], ["OWNER_ONLY", "Only me"]]) {
  test(`PATCH accepts owner thumbs up on a comment naming the flag and ${label}`, async () => {
    approvalComment.commentText = `Question: Switch ${key} to ${label}?`;
    assert.equal((await result(await PATCH(request("PATCH", { key, mode, reason })))).status, 200);
    assert.equal(approvalQueries.length, 1);
  });
}

test("PATCH returns a flag an agent turned Off to Owner + QA on the agent's comment", async () => {
  previousMode = "OFF";
  offChange = { agentId: "runner-3" };
  offUndoComment = { id: 123, agentId: "runner-3" };
  const response = await result(await PATCH(request("PATCH", { key, mode: "OWNER_AND_QA", reason })));
  assert.equal(response.status, 200);
  assert.equal(response.body.flag.mode, "OWNER_AND_QA");
  assert.deepEqual(writes, [[key, "OWNER_AND_QA", { userId: 6, agentId: "runner-3", agentName: "Runner 3", reason, source: "api" }]]);
  assert.equal(approvalQueries.length, 0);
  assert.equal(broadcasts, 1);
});

test("PATCH keeps Valentin's own Off behind his yes", async () => {
  previousMode = "OFF";
  offChange = { agentId: null };
  offUndoComment = { id: 123, agentId: "runner-3" };
  assert.deepEqual(await result(await PATCH(request("PATCH", { key, mode: "OWNER_AND_QA", reason }))), { status: 403, body: { error: approvalRequired } });
  assert.equal(writes.length, 0);
});

test("PATCH refuses an agent Off undo with a missing reason or a link that is not a ticket comment", async () => {
  previousMode = "OFF";
  offChange = { agentId: "runner-3" };
  offUndoComment = { id: 123, agentId: "runner-3" };
  for (const body of [{ key, mode: "OWNER_AND_QA" }, { key, mode: "OWNER_AND_QA", reason: "https://app.hypertask.ai/admin/flags" }]) {
    assert.deepEqual(await result(await PATCH(request("PATCH", body))), { status: 400, body: { error: "Reason must link to the approved ticket comment (#comment-<id>)" } });
  }
  assert.equal(writes.length, 0);
});

test("PATCH refuses an Off undo backed by a comment no agent wrote", async () => {
  previousMode = "OFF";
  offChange = { agentId: "runner-3" };
  offUndoComment = null;
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OWNER_AND_QA", reason })))).status, 403);
  assert.equal(writes.length, 0);
});

test("PATCH refuses an Off undo backed by another agent's comment", async () => {
  previousMode = "OFF";
  offChange = { agentId: "runner-3" };
  offUndoComment = { id: 123, agentId: "runner-9" };
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OWNER_AND_QA", reason })))).status, 403);
  assert.equal(writes.length, 0);
});

test("PATCH refuses an Off undo when the comment is edited under the lock", async () => {
  previousMode = "OFF";
  offChange = { agentId: "runner-3" };
  offUndoComment = { id: 123, agentId: "runner-3" };
  editOnUndoCommentLock = () => { offUndoComment.editedByAgentId = "runner-3"; };
  assert.deepEqual(await result(await PATCH(request("PATCH", { key, mode: "OWNER_AND_QA", reason }))), { status: 403, body: { error: approvalRequired } });
  assert.deepEqual(undoCommentLocks, [123]);
  assert.equal(writes.length, 0);
});

test("PATCH locks the undo comment before it reads it", async () => {
  previousMode = "OFF";
  offChange = { agentId: "runner-3" };
  offUndoComment = { id: 123, agentId: "runner-3" };
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OWNER_AND_QA", reason })))).status, 200);
  assert.deepEqual(undoCommentLocks, [123]);
  assert.deepEqual(lockQueries, []);
});

test("PATCH never widens an agent's Off to Everyone without Valentin's yes", async () => {
  previousMode = "OFF";
  offChange = { agentId: "runner-3" };
  offUndoComment = { id: 123, agentId: "runner-3" };
  assert.deepEqual(await result(await PATCH(request("PATCH", { key, mode: "EVERYONE", reason }))), { status: 403, body: { error: approvalRequired } });
  assert.equal(writes.length, 0);
});

test("PATCH accepts an HTML-only comment from the API with the mention span", async () => {
  approvalComment.commentText = "";
  approvalComment.text = `<p><strong><span data-type=\"mention\" class=\"mention\" data-id=\"Valentin Yeo\" data-label=\"name-6\">Valentin Yeo</span> Question: Switch ${key} to Off?</strong></p>`;
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OFF", reason })))).status, 200);
});

test("PATCH refuses an HTML-only comment holding a negated request", async () => {
  approvalComment.commentText = "";
  approvalComment.text = `<p><span data-type=\"mention\" class=\"mention\" data-id=\"Valentin Yeo\" data-label=\"name-6\">Valentin Yeo</span> Question: Do not Switch ${key} to Off?</p>`;
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OFF", reason })))).status, 403);
});

test("PATCH accepts the request after the @Valentin Yeo mention", async () => {
  approvalComment.commentText = `@Valentin Yeo Question: Switch ${key} to Off?`;
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OFF", reason })))).status, 200);
});

test("PATCH accepts thumbs up with a skin tone and visible text", async () => {
  approvalComment.commentText = null;
  approvalComment.text = `Question: Switch ${key} to Off?`;
  approvalComment.reactions[0].unified = "1f44d-1f3fd";
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OFF", reason })))).status, 200);
  assert.equal(approvalQueries.length, 1);
});

for (const [name, text] of [
  ["no question mark", `Switch ${key} to Off`],
  ["plain extra text after", `Question: Switch ${key} to Off? Thanks`],
]) {
  test(`PATCH accepts approval from ${name}`, async () => {
    approvalComment.commentText = text;
    await assertAllowed("thumbs-up", key, "OFF", [123]);
  });
}

for (const rejected of ["refusal after switch", "missing key", "wrong mode", "refusal naming both modes", "two requests", "prefix key", "negated request", "quoted request", "empty comment", "visible text differs from commentText", "no reaction", "agent reaction", "deleted agent reaction", "non-thumbs emoji", "old reaction", "other user reaction", "deleted reaction", "unknown comment", "different comment", "wrong project", "wrong ticket", "deleted ticket"]) {
  test(`PATCH refuses approval from ${rejected}`, async () => {
    const reaction = approvalComment.reactions[0];
    if (rejected === "refusal after switch") approvalComment.commentText = `Question: Switch ${key} to Off? No, keep it.`;
    if (rejected === "missing key") approvalComment.commentText = "Question: Switch another-flag to Off?";
    if (rejected === "wrong mode") approvalComment.commentText = `Question: Switch ${key} to Everyone?`;
    if (rejected === "refusal naming both modes") approvalComment.commentText = `Keep ${key} Off, not Everyone`;
    if (rejected === "two requests") approvalComment.commentText = `Question: Switch ${key} to Off? Or Switch ${key} to Everyone?`;
    if (rejected === "prefix key") approvalComment.commentText = `Question: Switch ${key}-extra to Off?`;
    if (rejected === "negated request") approvalComment.commentText = `Question: Do not Switch ${key} to Off?`;
    if (rejected === "quoted request") approvalComment.commentText = `He said "Question: Switch ${key} to Off?" earlier`;
    if (rejected === "empty comment") approvalComment.commentText = null;
    if (rejected === "visible text differs from commentText") {
      approvalComment.text = "Unrelated comment";
    }
    if (rejected === "no reaction") approvalComment.reactions = [];
    if (rejected === "agent reaction") reaction.agentId = "runner-3";
    if (rejected === "deleted agent reaction") reaction.agentDisplayName = "Deleted agent";
    if (rejected === "non-thumbs emoji") reaction.unified = "2764-fe0f";
    if (rejected === "old reaction") reaction.createdAt = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000 - 1000);
    if (rejected === "other user reaction") reaction.userId = 7;
    if (rejected === "deleted reaction") reaction.isDeleted = true;
    if (rejected === "different comment") approvalComment.id = 124;
    if (rejected === "wrong project") approvalComment.task.projectId = 15;
    if (rejected === "wrong ticket") approvalComment.task.uniqueIndex = 216;
    if (rejected === "deleted ticket") approvalComment.task.status = "Deleted";
    if (rejected === "unknown comment") approvalComment = null;
    assert.deepEqual(await result(await PATCH(request("PATCH", { key, mode: "OFF", reason }))), {
      status: 403, body: { error: approvalRequired },
    });
    assert.equal(writes.length, 0);
    assert.equal(broadcasts, 0);
    const early = ["unknown comment", "different comment", "wrong project", "wrong ticket", "deleted ticket"].includes(rejected);
    assert.deepEqual(calls, early ? ["rate-limit", "auth", "owner", "agent"] : ["rate-limit", "auth", "owner", "agent", "advisory-lock", "comment-lock", "reaction-lock", "approval"]);
    assert.equal(approvalQueries.length, early ? 0 : 1);
  });
}

for (const edited of ["long ago", "before thumbs up", "at thumbs up", "after thumbs up"]) {
  test(`PATCH refuses an edited comment ${edited} even with a valid thumbs up`, async () => {
    const createdAt = approvalComment.reactions[0].createdAt;
    approvalComment.editedAt = edited === "long ago" ? new Date(0)
      : new Date(createdAt.getTime() + (edited === "before thumbs up" ? -1000 : edited === "after thumbs up" ? 1000 : 0));
    assert.deepEqual(await result(await PATCH(request("PATCH", { key, mode: "OFF", reason }))), {
      status: 403, body: { error: approvalRequired },
    });
    assert.equal(approvalQueries[0].where.editedAt, null);
    assert.equal(writes.length, 0);
    assert.equal(broadcasts, 0);
  });
}

test("PATCH accepts an unedited comment with a valid owner thumbs up", async () => {
  assert.equal(approvalComment.editedAt, null);
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OFF", reason })))).status, 200);
  assert.equal(approvalQueries[0].where.editedAt, null);
  assert.equal(writes.length, 1);
  assert.equal(broadcasts, 1);
});

test("PATCH checks the visible text before legacy commentText", async () => {
  approvalComment.commentText = "Unrelated legacy comment";
  approvalComment.text = `<p>Question: Switch ${key} to Off?</p>`;
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OFF", reason })))).status, 200);
});

test("PATCH locks the comment and task, then reactions before reading approval and writing the flag", async () => {
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OFF", reason })))).status, 200);
  assert.deepEqual(lockQueries, [
    { sql: 'SELECT c.id FROM "Comment" c JOIN "Task" t ON t.id = c."taskId" WHERE c.id = ? AND t.id = ? AND t."projectId" = ? FOR UPDATE', commentId: 123 },
    { sql: 'SELECT id FROM "Reaction" WHERE "commentId" = ? FOR UPDATE', commentId: 123 },
  ]);
  assert.deepEqual(calls.slice(-4), ["comment-lock", "reaction-lock", "approval", "write"]);
});

const batchHtml = `<p>@Valentin Yeo Question: Switch other-flag to Everyone?</p><p>Switch ${key} to Owner + QA?</p><p>Switch third-flag to Off?</p>`;

test("PATCH still allows a batch thumbs up for each listed flag", async () => {
  approvalComment.commentText = "";
  approvalComment.text = batchHtml;
  const response = await result(await PATCH(request("PATCH", { key, mode: "OWNER_AND_QA", reason })));
  assert.equal(response.status, 200);
  assert.deepEqual(writes, [[key, "OWNER_AND_QA", { userId: 6, agentId: "runner-3", agentName: "Runner 3", reason, source: "api" }]]);
});

test("PATCH accepts a batch comment with any other text", async () => {
  approvalComment.commentText = "";
  approvalComment.text = `${batchHtml}<p>and also make it faster</p>`;
  await assertAllowed("thumbs-up", key, "OWNER_AND_QA", [123]);
});

for (const [name, setup, body] of [
  ["a mode the batch comment does not list for that flag", () => {}, { key, mode: "EVERYONE", reason }],
  ["a flag the batch comment does not list", () => {}, { key: "htpr-1-unlisted", mode: "OFF", reason }],
  ["a batch comment naming the flag twice", () => {
    approvalComment.text = `<p>Question: Switch ${key} to Owner + QA?</p><p>Switch ${key} to Everyone?</p>`;
  }, { key, mode: "EVERYONE", reason }],
  ["an edited batch comment", () => { approvalComment.editedAt = new Date(); }, { key, mode: "OWNER_AND_QA", reason }],
  ["a batch comment without Valentin's own thumbs up", () => {
    approvalComment.reactions[0].agentId = "runner-3";
  }, { key, mode: "OWNER_AND_QA", reason }],
]) {
  test(`PATCH refuses ${name}`, async () => {
    approvalComment.commentText = "";
    approvalComment.text = batchHtml;
    setup();
    const response = await result(await PATCH(request("PATCH", body)));
    assert.equal(response.status, 403);
    assert.equal(writes.length, 0);
  });
}

test("PATCH stops before reaction locks when the verified comment/task binding changed", async () => {
  commentLockLost = true;
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OFF", reason })))).status, 403);
  assert.equal(lockQueries.length, 1);
  assert.equal(approvalQueries.length, 0);
  assert.equal(writes.length, 0);
});

function ticketComment(id, text, overrides = {}) {
  return {
    id, taskId: 900, text, commentText: "", creatorId: 6, agentId: "runner-3", agentDisplayName: null,
    editedAt: null, editedByUserId: null, editedByAgentId: null,
    createdAt: new Date(approvalComment.createdAt.getTime() - 1000), ...overrides,
  };
}
function ticketYes(text = "Yes") {
  Object.assign(approvalComment, { text, commentText: "", agentId: null, reactions: [] });
  ticketComments = [ticketComment(100, `Question: Switch ${key} to Everyone?`)];
}
function chatRecord(text = `Valentin said in chat (${new Date().toISOString().slice(0, 10)}): "yes, ship it"`, leadId = FLAG_CHAT_RECORD_AGENT_ID, leadName = "HT Product Lead") {
  ticketYes(text);
  approvalComment.agentId = leadId;
  approvalComment.agentDisplayName = leadName;
  ctx.agentId = leadId;
}
const shapedQuestion = (key, mode) => `<p><strong>What this is:</strong> the flag that keeps a running chat.</p>
<p>It changes what every customer sees.</p>
<p><strong>Question:</strong> Switch ${key} to ${mode}?</p>
<p><strong>My recommendation:</strong> Yes.</p>
<p><strong>Why:</strong> live QA passed.</p>
<p><strong>Yes:</strong> everyone gets it.</p>
<p><strong>No:</strong> it stays with me and QA.</p>`;

async function assertAllowed(kind, requestedKey = key, mode = "EVERYONE", questionCommentIds = [100]) {
  const response = await result(await PATCH(request("PATCH", { key: requestedKey, mode, reason })));
  assert.equal(response.status, 200);
  assert.equal(response.body.flag.mode, mode);
  assert.equal(writes.at(-1)[0], requestedKey);
  assert.deepEqual(approvalLogs.at(-1), ["[feature-flags] approval", JSON.stringify({
    key: requestedKey, mode, kind, approvalCommentId: 123, questionCommentIds, verdict: "yes", classifier: "v1",
  })]);
  assert.equal(approvalLogs.length, writes.length);
}
async function assertRefused(message = approvalRequired, mode = "EVERYONE") {
  assert.deepEqual(await result(await PATCH(request("PATCH", { key, mode, reason }))), {
    status: 403, body: { error: message },
  });
  assert.equal(writes.length, 0);
  assert.equal(broadcasts, 0);
  assert.equal(approvalLogs.length, 0);
}

test("PATCH accepts the 6371 replica: recommendation, switch question, human Yes", async () => {
  const mobileKey = "htpr-6371-mobile-search";
  ticketYes();
  ticketComments[0].text = `Question: Switch ${mobileKey} to Everyone?`;
  ticketComments.unshift(ticketComment(99, "Recommendation: the mobile search is ready", {
    createdAt: new Date(approvalComment.createdAt.getTime() - 2000),
  }));
  await assertAllowed("ticket-yes", mobileKey);
  assert.deepEqual(candidateLocks, [100]);
});

for (const answer of ["works, release it", "ship it"]) {
  test(`PATCH accepts human ${JSON.stringify(answer)} after one switch question`, async () => {
    ticketYes(answer);
    await assertAllowed("ticket-yes");
  });
}

test("PATCH accepts thumbs-up on a free-wording switch question", async () => {
  approvalComment.text = `@Valentin Yeo can I switch ${key}? Switch ${key} to Everyone`;
  await assertAllowed("thumbs-up", key, "EVERYONE", [123]);
});

test("PATCH refuses a conditional switch question even with a thumbs-up", async () => {
  approvalComment.text = `Switch ${key} to Everyone only if I approve tomorrow`;
  await assertRefused();
});

test("PATCH accepts the lead in-chat record of yes, ship it", async () => {
  chatRecord();
  await assertAllowed("chat-record");
});

for (const [leadId, leadName, header] of [
  ["27e94f72-2923-4651-8e2e-fed2a964bea8", "HT Product Lead", "@HT Product Lead "],
  ["789cde5e-cb1a-4311-9607-0e8f1dca15b3", "HT Flags Lead", "@HT Flags Lead "],
  ["bugs-lead", "HT Bugs Lead", ""],
  ["chief-of-staff", "Chief Of Staff", ""],
]) {
  test(`PATCH accepts ${leadName} in-chat record`, async () => {
    chatRecord(`${header}Valentin said in chat (${new Date().toISOString().slice(0, 10)}): "yes, ship it". Switch ${key} to Everyone`, leadId, leadName);
    ticketComments = [];
    await assertAllowed("chat-record", key, "EVERYONE", [123]);
  });

  test(`owner request accepts ${leadName}`, async () => {
    const body = ownerBody(leadId);
    assert.equal((await result(await PATCH(request("PATCH", body)))).status, 200);
    assert.equal(writes.length, 1);
    assert.equal(auditLogs.at(-1).agentId, leadId);
  });

  test(`PATCH accepts ${leadName} citing another manager's in-chat record`, async () => {
    chatRecord(undefined, leadId, leadName);
    approvalComment.agentId = leadId === FLAG_CHAT_RECORD_AGENT_ID ? "789cde5e-cb1a-4311-9607-0e8f1dca15b3" : FLAG_CHAT_RECORD_AGENT_ID;
    await assertAllowed("chat-record");
  });

  test(`owner request accepts ${leadName} citing another manager's comment`, async () => {
    const body = ownerBody(leadId);
    approvalComment.agentId = FLAG_CHAT_RECORD_AGENT_ID;
    assert.equal((await result(await PATCH(request("PATCH", body)))).status, 200);
    assert.equal(writes.length, 1);
    assert.equal(auditLogs.at(-1).source, reason);
  });
}

test("PATCH accepts a lead in-chat record with a trailing period", async () => {
  chatRecord();
  approvalComment.text += ".";
  await assertAllowed("chat-record");
});

test("PATCH accepts a dated chat record after a leading mention", async () => {
  chatRecord();
  approvalComment.text = `@Valentin Yeo ${approvalComment.text}`;
  await assertAllowed("chat-record");
});

test("PATCH accepts the lead in-chat record naming its own switch without an earlier question", async () => {
  chatRecord(`Valentin said in chat (${new Date().toISOString().slice(0, 10)}): "yes, ship it". Switch ${key} to Off`);
  ticketComments = [];
  await assertAllowed("chat-record", key, "OFF", [123]);
  assert.deepEqual(candidateLocks, []);
});

for (const mode of ["OFF", "EVERYONE"]) {
  test(`PATCH refuses a runner citing the lead in-chat record to switch ${mode}`, async () => {
    const label = mode === "OFF" ? "Off" : "Everyone";
    chatRecord(`Valentin said in chat (${new Date().toISOString().slice(0, 10)}): "yes, ship it". Switch ${key} to ${label}`);
    ticketComments = [];
    ctx.agentId = "runner-3";
    await assertRefused(approvalRequired, mode);
  });
}

test("PATCH accepts a lead in-chat record followed only by punctuation-separated batch switch clauses", async () => {
  chatRecord(`Valentin said in chat (${new Date().toISOString().slice(0, 10)}): "yes, ship it". Switch ${key} to Only me?; Switch other-flag to Owner + QA!`);
  ticketComments = [];
  await assertAllowed("chat-record", key, "OWNER_ONLY", [123]);
  await assertAllowed("chat-record", "other-flag", "OWNER_AND_QA", [123]);
});

test("PATCH refuses the lead in-chat record naming its own switch when the quote is no", async () => {
  chatRecord(`Valentin said in chat (${new Date().toISOString().slice(0, 10)}): "no". Switch ${key} to Off`);
  ticketComments = [];
  await assertRefused(approvalRequired, "OFF");
});

function quoteBlockRecord(inner = "yes, ship it", tail = "") {
  const day = new Date().toISOString().slice(0, 10);
  chatRecord(`<p>Valentin said in chat (${day}):</p><blockquote><p>${inner}</p></blockquote>${tail}`);
}

test("PATCH accepts a chat approval inside a quote block", async () => {
  quoteBlockRecord();
  await assertAllowed("chat-record");
});

test("PATCH accepts a quote-block chat record that names its switch", async () => {
  quoteBlockRecord("yes, ship it", `<p>Switch ${key} to Off</p>`);
  ticketComments = [];
  await assertAllowed("chat-record", key, "OFF", [123]);
});

test("PATCH accepts quote-block batch switches", async () => {
  quoteBlockRecord("yes, ship it", `<p>Switch ${key} to Only me?</p><p>Switch other-flag to Owner + QA!</p>`);
  ticketComments = [];
  await assertAllowed("chat-record", key, "OWNER_ONLY", [123]);
  await assertAllowed("chat-record", "other-flag", "OWNER_AND_QA", [123]);
});

test("PATCH accepts a quote-block off order only when the mode is Off", async () => {
  quoteBlockRecord("turn it off", `<p>Switch ${key} to Off</p>`);
  ticketComments = [];
  await assertAllowed("chat-record", key, "OFF", [123]);
});

test("PATCH refuses a conditional off order in a quote block", async () => {
  quoteBlockRecord("turn it off but only after QA", `<p>Switch ${key} to Off</p>`);
  ticketComments = [ticketComment(100, `Question: Switch ${key} to Off?`)];
  await assertRefused(approvalRequired, "OFF");
});

test("PATCH refuses an off order that is only provided QA passes", async () => {
  quoteBlockRecord("turn it off provided QA passes", `<p>Switch ${key} to Off</p>`);
  ticketComments = [];
  await assertRefused(approvalRequired, "OFF");
});

test("PATCH refuses a conditional off quote that uses an earlier Off question", async () => {
  quoteBlockRecord("turn it off provided QA passes");
  ticketComments = [ticketComment(100, `Question: Switch ${key} to Off?`)];
  await assertRefused(approvalRequired, "OFF");
});

test("PATCH accepts a punctuated bare off quote that uses an earlier Off question", async () => {
  quoteBlockRecord("turn it off!");
  ticketComments = [ticketComment(100, `Question: Switch ${key} to Off?`)];
  await assertAllowed("chat-record", key, "OFF", [100]);
});

test("PATCH refuses an off order that waits until QA passes", async () => {
  quoteBlockRecord("turn it off when QA passes", `<p>Switch ${key} to Off</p>`);
  ticketComments = [];
  await assertRefused(approvalRequired, "OFF");
});

test("PATCH refuses a deferred off order whose switch sits in a template", async () => {
  templateQuestionFlagOn = true;
  quoteBlockRecord(`turn it off after QA. What this is: a flag. Question: Switch ${key} to Off? My recommendation: Yes.`);
  ticketComments = [];
  await assertRefused(approvalRequired, "OFF");
});

test("PATCH refuses a quote-block off order for Everyone", async () => {
  quoteBlockRecord("turn it off");
  await assertRefused();
});

test("PATCH refuses a nested quote block", async () => {
  const day = new Date().toISOString().slice(0, 10);
  chatRecord(`<p>Valentin said in chat (${day}):</p><blockquote><blockquote><p>yes, ship it</p></blockquote></blockquote>`);
  await assertRefused();
});

test("PATCH refuses chat words that are not inside the quote block", async () => {
  const day = new Date().toISOString().slice(0, 10);
  chatRecord(`<p>Valentin said in chat (${day}): yes, ship it</p>`);
  await assertRefused();
});

test("PATCH refuses a conditional quote-block approval", async () => {
  quoteBlockRecord("yes, but only if tests pass");
  await assertRefused();
});

test("PATCH refuses a quote-block approval from a runner", async () => {
  quoteBlockRecord("turn it off", `<p>Switch ${key} to Off</p>`);
  approvalComment.agentId = "runner-3";
  ticketComments = [];
  await assertRefused(approvalRequired, "OFF");
});

test("PATCH refuses an edited quote-block approval", async () => {
  quoteBlockRecord();
  approvalComment.editedAt = new Date();
  await assertRefused();
});

test("PATCH refuses a stale quote-block date", async () => {
  chatRecord('<p>Valentin said in chat (2020-01-01):</p><blockquote><p>yes, ship it</p></blockquote>');
  await assertRefused();
});

test("PATCH refuses a quote-block yes for a different mode", async () => {
  quoteBlockRecord();
  await assertRefused(approvalRequired, "OFF");
});

test("PATCH refuses a quote-block chat record with unrelated trailing text", async () => {
  quoteBlockRecord("yes, ship it", "<p>Thanks</p>");
  await assertRefused();
});

test("PATCH accepts both batch keys after one question comment and one human yes", async () => {
  ticketYes();
  ticketComments[0].text += "\nSwitch other-flag to Off?";
  await assertAllowed("ticket-yes");
  await assertAllowed("ticket-yes", "other-flag", "OFF");
  assert.equal(writes.length, 2);
});

for (const [name, setup] of [
  ["another user's yes", () => { approvalComment.creatorId = 7; }],
  ["agent-authored owner yes", () => { approvalComment.agentId = "runner-3"; }],
  ["display-name-only agent yes", () => { approvalComment.agentDisplayName = "Deleted agent"; }],
  ["yes with editedAt", () => { approvalComment.editedAt = new Date(); }],
  ["yes with editedByAgentId", () => { approvalComment.editedByAgentId = "runner-3"; }],
  ["yes with editedByUserId", () => { approvalComment.editedByUserId = 6; }],
  ["yes older than seven days", () => {
    approvalComment.createdAt = new Date(Date.now() - week - 1000);
    ticketComments[0].createdAt = new Date(approvalComment.createdAt.getTime() - 1000);
  }],
]) {
  test(`PATCH refuses ${name}`, async () => {
    ticketYes();
    setup();
    await assertRefused();
  });
}

for (const answer of ["yes but not on phone", "yes?", "maybe", "the release failed", "hmm"]) {
  test(`PATCH refuses human answer ${JSON.stringify(answer)}`, async () => {
    ticketYes(answer);
    await assertRefused();
  });
}

test("PATCH refuses a long human no with the said-no message", async () => {
  ticketYes("No this theme is horrible and needs a lot more work");
  await assertRefused("Valentin said no on comment 123; no switch");
});

for (const [name, setup] of [
  ["yes posted before the question", () => { ticketComments[0].createdAt = new Date(approvalComment.createdAt.getTime() + 1000); }],
  ["question older than seven days before yes", () => { ticketComments[0].createdAt = new Date(approvalComment.createdAt.getTime() - week - 1000); }],
  ["two separate question comments", () => { ticketComments.push(ticketComment(101, "Switch other-flag to Off?")); }],
  ["zero switch questions", () => { ticketComments = []; }],
  ["question before the previous human comment", () => {
    ticketComments.push(ticketComment(101, "hmm", { agentId: null, createdAt: new Date(approvalComment.createdAt.getTime() - 500) }));
  }],
  ["question before an edited previous human comment", () => {
    ticketComments.push(ticketComment(101, "Earlier answer", { agentId: null, editedAt: new Date(), createdAt: new Date(approvalComment.createdAt.getTime() - 500) }));
  }],
  ["negated question with a yes", () => { ticketComments[0].text = `Do not switch ${key} to Everyone`; }],
]) {
  test(`PATCH refuses ${name} as ambiguous or missing`, async () => {
    ticketYes();
    setup();
    await assertRefused(ambiguousQuestion);
  });
}

for (const path of ["yes", "thumbs-up"]) {
  test(`PATCH refuses a later human no withdrawing ${path}`, async () => {
    if (path === "yes") ticketYes();
    else approvalComment.text = `Switch ${key} to Everyone`;
    ticketComments.push(ticketComment(124, "no", { agentId: null, createdAt: new Date(approvalComment.createdAt.getTime() + 1000) }));
    await assertRefused("Valentin said no after that approval (comment 124)");
  });
}

test("PATCH accepts a fresh thumbs-up after a human no using the newest qualifying reaction", async () => {
  const now = Date.now();
  approvalComment.text = `Switch ${key} to Everyone`;
  approvalComment.createdAt = new Date(now - 4000);
  const reaction = approvalComment.reactions[0];
  reaction.createdAt = new Date(now - 3000);
  ticketComments.push(ticketComment(124, "no", { agentId: null, createdAt: new Date(now - 2000) }));
  approvalComment.reactions.push({ ...reaction, createdAt: new Date(now - 1000) });
  approvalComment.reactions.push({ ...reaction, agentId: "impostor", createdAt: new Date(now) });
  await assertAllowed("thumbs-up", key, "EVERYONE", [123]);
});

test("PATCH refuses a human no after the newest qualifying thumbs-up", async () => {
  const now = Date.now();
  approvalComment.text = `Switch ${key} to Everyone`;
  approvalComment.createdAt = new Date(now - 4000);
  const reaction = approvalComment.reactions[0];
  reaction.createdAt = new Date(now - 3000);
  approvalComment.reactions.push({ ...reaction, createdAt: new Date(now - 2000) });
  ticketComments.push(ticketComment(124, "no", { agentId: null, createdAt: new Date(now - 1000) }));
  approvalComment.reactions.push({ ...reaction, agentId: "impostor", createdAt: new Date(now) });
  await assertRefused("Valentin said no after that approval (comment 124)");
});

test("PATCH refuses a chat record posted after a human no on its recorded UTC date", async (t) => {
  const now = Date.parse("2026-10-24T12:00:00.000Z");
  t.mock.method(Date, "now", () => now);
  chatRecord(`Valentin said in chat (2026-10-24): "yes, ship it". Switch ${key} to Everyone`);
  approvalComment.createdAt = new Date(now - 1000);
  ticketComments = [ticketComment(122, "no", { agentId: null, createdAt: new Date("2026-10-24T00:00:00.000Z") })];
  await assertRefused("Valentin said no after that approval (comment 122)");
});

test("PATCH accepts a chat record when the human no predates its recorded UTC date", async (t) => {
  const now = Date.parse("2026-10-24T12:00:00.000Z");
  t.mock.method(Date, "now", () => now);
  chatRecord(`Valentin said in chat (2026-10-24): "yes, ship it". Switch ${key} to Everyone`);
  approvalComment.createdAt = new Date(now - 1000);
  ticketComments = [ticketComment(122, "no", { agentId: null, createdAt: new Date("2026-10-23T23:59:59.999Z") })];
  await assertAllowed("chat-record", key, "EVERYONE", [123]);
});

test("PATCH refuses a later edited human no withdrawing yes", async () => {
  ticketYes();
  ticketComments.push(ticketComment(124, "no", {
    agentId: null, editedAt: new Date(), editedByUserId: 6,
    createdAt: new Date(approvalComment.createdAt.getTime() + 1000),
  }));
  await assertRefused("Valentin said no after that approval (comment 124)");
});

for (const [name, setup] of [
  ["chat record by another agent with the lead display name", () => { approvalComment.agentId = "impostor"; }],
  ["chat record by a revoked lead", () => { leadAgent.revokedAt = new Date(); }],
  ["negated chat record", () => { approvalComment.text = 'Valentin did not say in chat: "yes, ship it"'; }],
  ["chat record missing date", () => { approvalComment.text = 'Valentin said in chat: "yes, ship it"'; }],
  ["chat record with stale 2020-01-01 date", () => { approvalComment.text = 'Valentin said in chat (2020-01-01): "yes, ship it"'; }],
  ["chat record with future date", () => { approvalComment.text = `Valentin said in chat (${new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)}): "yes, ship it"`; }],
  ["chat record with unparseable date", () => { approvalComment.text = 'Valentin said in chat (2026-99-99): "yes, ship it"'; }],
  ["chat record with text before the prefix", () => { approvalComment.text = `Earlier discussion: ${approvalComment.text}`; }],
  ["chat record without in chat", () => { approvalComment.text = `Valentin said (${new Date().toISOString().slice(0, 10)}): "yes, ship it"`; }],
  ["chat record quoting no", () => { approvalComment.text = `Valentin said in chat (${new Date().toISOString().slice(0, 10)}): "no"`; }],
  ["chat record with trailing denial", () => { approvalComment.text += ", but not for this flag."; }],
  ["chat record with unrelated trailing text", () => { approvalComment.text += ". Thanks"; }],
  ["chat record with denial after a switch clause", () => { approvalComment.text += `. Switch ${key} to Everyone, but not for this flag.`; }],
  ["chat record with unrelated text before a switch clause", () => { approvalComment.text += `. Please Switch ${key} to Everyone`; }],
  ["chat record with two quoted spans", () => { approvalComment.text += ' "yes"'; }],
  ["chat record with an unmatched extra quote", () => { approvalComment.text += ' "'; }],
  ["chat record from a lead owned by another user", () => { leadAgent.userId = 7; }],
  ["chat record from a missing lead", () => { delete agents.impostor; approvalComment.agentId = "impostor"; }],
]) {
  test(`PATCH refuses ${name}`, async () => {
    chatRecord();
    setup();
    await assertRefused();
  });
}

test("PATCH refuses a rolled-over chat record date within the freshness window", async (t) => {
  const now = Date.parse("2026-03-02T12:00:00.000Z");
  t.mock.method(Date, "now", () => now);
  chatRecord('Valentin said in chat (2026-02-30): "yes, ship it"');
  approvalComment.createdAt = new Date(now);
  ticketComments[0].createdAt = new Date(now - 1000);
  await assertRefused();
});

test("PATCH refuses yes when the requested mode differs from the question", async () => {
  ticketYes();
  await assertRefused(approvalRequired, "OFF");
});

for (const field of ["editedAt", "editedByUserId", "editedByAgentId"]) {
  test(`PATCH refuses a yes for a question with ${field}`, async () => {
    ticketYes();
    ticketComments[0][field] = field === "editedAt" ? new Date() : field === "editedByUserId" ? 6 : "runner-3";
    await assertRefused();
  });
}

test("PATCH re-reads a candidate after locking and refuses an edit during the lock", async () => {
  ticketYes();
  editOnCandidateLock = () => { ticketComments[0].editedByAgentId = "runner-3"; };
  await assertRefused();
  assert.deepEqual(candidateLocks, [100]);
});

test("PATCH orders equal-time questions before approval by id", async () => {
  ticketYes();
  ticketComments[0].createdAt = approvalComment.createdAt;
  await assertAllowed("ticket-yes");
});

test("PATCH treats a higher-id equal-time human no as withdrawal", async () => {
  ticketYes();
  ticketComments.push(ticketComment(124, "no", { agentId: null, createdAt: approvalComment.createdAt }));
  await assertRefused("Valentin said no after that approval (comment 124)");
});

test("PATCH accepts a thumbs up on a Question in the required shape once its switch is on", async () => {
  templateQuestionFlagOn = true;
  approvalComment.text = shapedQuestion(key, "Everyone");
  await assertAllowed("thumbs-up", key, "EVERYONE", [123]);
});

test("PATCH refuses a Question in the required shape while its switch is off", async () => {
  approvalComment.text = shapedQuestion(key, "Everyone");
  await assertRefused();
});

test("PATCH refuses a shaped Question whose own question line hedges", async () => {
  templateQuestionFlagOn = true;
  approvalComment.text = shapedQuestion(key, "Everyone").replace("to Everyone?", "to Everyone only if QA is green?");
  await assertRefused();
});

function ownerBody(leadId = FLAG_CHAT_RECORD_AGENT_ID) {
  ctx.agentId = leadId;
  approvalComment.agentId = null;
  approvalComment.commentText = "Please release this for everyone";
  return { key, mode: "EVERYONE", ownerRequest: { source: reason, quote: "release this", requestedAt: approvalComment.createdAt.toISOString() } };
}

test("trusted lead records owner intent without exposing its quote", async () => {
  const body = ownerBody();
  assert.equal((await result(await PATCH(request("PATCH", body)))).status, 200);
  assert.equal(writes[0][2].reason, reason);
  assert.equal(auditLogs[0].source, reason);
  assert.equal(auditLogs[0].quoteSha256, createHash("sha256").update(body.ownerRequest.quote).digest("hex"));
  assert.equal(JSON.stringify({ auditLogs, approvalLogs, writes }).includes(body.ownerRequest.quote), false);
  assert.ok(calls.indexOf("advisory-lock") < calls.indexOf("comment-lock"));
});

for (const refusal of ["No", "Do not switch"]) {
  for (const source of ["human", "chat"]) {
    test(`owner request refuses ${source} source quote: ${refusal}`, async () => {
      const body = ownerBody();
      approvalComment.agentId = source === "chat" ? FLAG_CHAT_RECORD_AGENT_ID : null;
      approvalComment.commentText = source === "chat" ? `Valentin said: ${refusal}` : refusal;
      body.ownerRequest.quote = refusal;
      assert.equal((await result(await PATCH(request("PATCH", body)))).status, 403);
      assert.equal(writes.length, 0);
      assert.equal(auditLogs.length, 0);
    });
  }
}

test("owner request refuses a human source no even when the quote omits it", async () => {
  const body = ownerBody();
  approvalComment.commentText = "No, do not release this";
  assert.equal((await result(await PATCH(request("PATCH", body)))).status, 403);
  assert.equal(writes.length, 0);
});

for (const [id, status] of [[122, 200], [124, 403]]) {
  test(`owner request ${status === 200 ? "allows earlier" : "refuses later"} equal-time human no`, async () => {
    const body = ownerBody();
    ticketComments.push(ticketComment(id, "No", { agentId: null, createdAt: approvalComment.createdAt }));
    assert.equal((await result(await PATCH(request("PATCH", body)))).status, status);
    assert.equal(writes.length, status === 200 ? 1 : 0);
  });
}

test("trusted chat request treats an equal-time human no as withdrawal regardless of id", async () => {
  const body = ownerBody();
  approvalComment.agentId = FLAG_CHAT_RECORD_AGENT_ID;
  ticketComments.push(ticketComment(122, "No", { agentId: null, createdAt: approvalComment.createdAt }));
  assert.equal((await result(await PATCH(request("PATCH", body)))).status, 403);
  assert.equal(writes.length, 0);
});

for (const scenario of ["role", "agent", "revoked", "owner-link", "source-author", "edited", "scope", "quote", "blank", "future", "source-time", "runner-source", "revoked-source", "foreign-source", "stale", "withdrawal", "replay", "receipt"]) {
  test(`owner request refuses ${scenario}`, async () => {
    const body = ownerBody();
    if (scenario === "role") ctx.agentRole = "read";
    if (scenario === "agent") ctx.agentId = "runner-3";
    if (scenario === "revoked") leadAgent.revokedAt = new Date();
    if (scenario === "owner-link") leadAgent.userId = 7;
    if (scenario === "source-author") approvalComment.creatorId = 7;
    if (scenario === "edited") approvalComment.editedByUserId = 6;
    if (scenario === "scope") approvalComment.task.projectId = 99;
    if (scenario === "quote") body.ownerRequest.quote = "not present";
    if (scenario === "blank") body.ownerRequest.quote = "   ";
    if (scenario === "future") body.ownerRequest.requestedAt = new Date(Date.now() + 60000).toISOString();
    if (scenario === "source-time") { approvalComment.agentId = FLAG_CHAT_RECORD_AGENT_ID; body.ownerRequest.requestedAt = new Date(approvalComment.createdAt.getTime() + 1).toISOString(); }
    if (scenario === "runner-source") approvalComment.agentId = "runner-3";
    if (scenario === "revoked-source") { approvalComment.agentId = flagsLeadId; agents[flagsLeadId].revokedAt = new Date(); }
    if (scenario === "foreign-source") { approvalComment.agentId = flagsLeadId; agents[flagsLeadId].userId = 7; }
    if (scenario === "stale") body.ownerRequest.requestedAt = new Date(Date.now() - week - 1000).toISOString();
    if (scenario === "withdrawal") ticketComments.push({ ...approvalComment, id: 124, createdAt: new Date(approvalComment.createdAt.getTime() + 1), commentText: "No" });
    if (scenario === "replay") latestChange = { newMode: "OFF" };
    if (scenario === "receipt") { delete body.ownerRequest; body.review = 1; }
    assert.ok([400, 403].includes((await result(await PATCH(request("PATCH", body)))).status));
    assert.equal(writes.length, 0);
    assert.equal(auditLogs.length, 0);
  });
}

for (const role of ["read", "write"]) {
  test(`PATCH ${role === "read" ? "refuses" : "allows"} stored ${role}`, async () => {
    const body = ownerBody();
    ctx.agentRole = undefined;
    storedRole = role;
    const response = await result(await PATCH(request("PATCH", body)));
    assert.equal(response.status, role === "read" ? 403 : 200);
    if (role === "read") assert.equal(response.body.code, "insufficient_scope");
    assert.equal(writes.length, role === "read" ? 0 : 1);
    assert.equal(broadcasts, role === "read" ? 0 : 1);
    assert.equal(legacyFlagReads, 0);
    assert.equal(calls.filter((call) => call === "role-lookup").length, 1);
  });
}

test("trusted lead source may record an earlier owner request", async () => {
  const body = ownerBody();
  approvalComment.agentId = FLAG_CHAT_RECORD_AGENT_ID;
  body.ownerRequest.requestedAt = new Date(approvalComment.createdAt.getTime() - 60000).toISOString();
  assert.equal((await result(await PATCH(request("PATCH", body)))).status, 200);
});

for (const mode of ["OWNER_ONLY", "OWNER_AND_QA", "EVERYONE", "OFF"]) {
  for (const flagKey of [key, "htpr-7980-stripe-portal-billing", "yper4-651-self-follow-quiet"]) {
    test(`owner request permits ${mode} for ${flagKey} without legacy flags`, async () => {
      const body = ownerBody();
      body.key = flagKey;
      body.mode = mode;
      templateQuestionFlagOn = false;
      legacyFlagsFail = true;
      assert.equal((await result(await PATCH(request("PATCH", body)))).status, 200);
      assert.equal(writes[0][0], flagKey);
      assert.equal(writes[0][1], mode);
      assert.equal(legacyFlagReads, 0);
    });
  }
}

test("owner request permits a later same-mode change", async () => {
  const body = ownerBody();
  latestChange = { newMode: body.mode };
  assert.equal((await result(await PATCH(request("PATCH", body)))).status, 200);
});

for (const field of ["reason", "review", "failure"]) {
  test(`owner request rejects additional ${field} evidence`, async () => {
    const body = ownerBody();
    body[field] = field === "reason" ? reason : "evidence";
    assert.equal((await result(await PATCH(request("PATCH", body)))).status, 400);
    assert.equal(writes.length, 0);
  });
}

for (const [name, modify] of [
  ["extra field", (e) => { e.extra = true; }],
  ["malformed date", (e) => { e.requestedAt = "2026-02-30T00:00:00Z"; }],
  ["invalid date", (e) => { e.requestedAt = "not a date"; }],
  ["blank visible quote", (e) => { e.quote = "<p> </p>"; }],
  ["oversized quote", (e) => { e.quote = "x".repeat(1001); }],
  ["source suffix", (e) => { e.source += "?extra=1"; }],
]) {
  test(`owner request rejects ${name}`, async () => {
    const body = ownerBody();
    modify(body.ownerRequest);
    assert.equal((await result(await PATCH(request("PATCH", body)))).status, 400);
    assert.equal(writes.length, 0);
  });
}

test("failure hold does not read legacy rollout flags", async () => {
  previousMode = "EVERYONE";
  legacyFlagsFail = true;
  assert.equal((await result(await PATCH(request("PATCH", { key, mode: "OWNER_AND_QA", failure: "live QA failed" })))).status, 200);
  assert.equal(legacyFlagReads, 0);
});

test("owner request accepts a request time just before the human comment", async () => {
  const body = ownerBody();
  body.ownerRequest.requestedAt = new Date(approvalComment.createdAt.getTime() - 1).toISOString();
  assert.equal((await result(await PATCH(request("PATCH", body)))).status, 200);
});

function directBody(agentId, mode = "EVERYONE", quote = "please roll it out") {
  ctx.agentId = agentId;
  approvalComment = null;
  leaseFlagOn = true;
  return { key, mode, ownerRequest: { quote, requestedAt: new Date(Date.now() - 1000).toISOString() } };
}
async function assertStatusWithoutChange(body, status = 403) {
  const response = await result(await PATCH(request("PATCH", body)));
  assert.deepEqual([response.status, writes, auditLogs], [status, [], []]);
  return response.body.error;
}

for (const [agentId, displayName] of Object.entries(managers)) {
  for (const [mode, quote] of [
    ["EVERYONE", "the account switcher is live but is it not rolled out to everyone? i can only see it on my own account can we please roll it out to everyone"],
    ["OFF", "kill the graphite 2 theme flag we dont need that"], ["OWNER_AND_QA", "back to qa only"], ["OWNER_ONLY", "only me for now"],
  ]) {
    test(`${displayName} switches ${mode} on a direct chat request without a comment or lease`, async () => {
      const body = directBody(agentId, mode, quote);
      assert.equal((await result(await PATCH(request("PATCH", body)))).status, 200);
      assert.deepEqual(writes, [[key, mode, { userId: 6, agentId, agentName: displayName, reason: `direct-chat:${displayName}`, source: "api" }]]);
      assert.deepEqual(auditLogs, [{
        event: "flag_owner_request", key, mode, agentId, source: "direct-chat", reason: `direct-chat:${displayName}`,
        requestedAt: body.ownerRequest.requestedAt, quoteSha256: createHash("sha256").update(quote).digest("hex"),
      }]);
      assert.deepEqual([leaseFlagReads, lockQueries], [0, []]);
    });
  }
}

test("a manager without a lease is still refused on a reason link", async () => {
  chatRecord();
  leaseFlagOn = true;
  assert.match(await assertStatusWithoutChange({ key, mode: "EVERYONE", reason }), /no grant sent/);
});

for (const [name, setup, status = 403] of [
  ["a runner", () => { ctx.agentId = "runner-3"; }],
  ["a revoked manager", () => { leadAgent.revokedAt = new Date(); }],
  ["a manager owned by another user", () => { leadAgent.userId = 7; }],
  ["a refusal quote", (body) => { body.ownerRequest.quote = "No, keep it"; }],
  ["a stop quote", (body) => { body.ownerRequest.quote = "stop, not this one"; }],
  ["a future request", (body) => { body.ownerRequest.requestedAt = new Date(Date.now() + 60000).toISOString(); }],
  ["a request older than seven days", (body) => { body.ownerRequest.requestedAt = new Date(Date.now() - week - 1000).toISOString(); }],
  ["a request superseded by a later switch", () => { latestChange = { newMode: "OFF" }; }],
  ["an empty source", (body) => { body.ownerRequest.source = ""; }, 400],
]) {
  test(`direct chat request refuses ${name}`, async () => {
    const body = directBody(FLAG_CHAT_RECORD_AGENT_ID);
    setup(body);
    await assertStatusWithoutChange(body, status);
  });
}

test("a runner cannot use an owner request to undo an agent Off", async () => {
  previousMode = "OFF";
  offChange = { agentId: "runner-3" }; offUndoComment = { id: 123, agentId: "runner-3" };
  await assertStatusWithoutChange({ ...ownerBody("runner-3"), mode: "OWNER_AND_QA" });
});
