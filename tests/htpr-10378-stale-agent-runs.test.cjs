const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const AGENT_A = "11111111-1111-4111-8111-111111111111", AGENT_B = "22222222-2222-4222-8222-222222222222", AGENT_C = "33333333-3333-4333-8333-333333333333";
const HOUR = 60 * 60 * 1000;
const noop = async () => {};
const jsonRes = { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } };
const FLAGS = { "@/lib/flags": { HTPR_10378_STALE_AGENT_RUN_CLEANUP_FLAG: "htpr-10378-stale-agent-run-cleanup", ...stubFlags({ "htpr-10378-stale-agent-run-cleanup": true }) } };

function webhookOutbox(state) {
  const lookups = [], stopped = [], published = [];
  return {
    lookups, stopped, published,
    stub: { "@/lib/agentWebhooks/outbox": {
      persistAgentRunStoppedWebhook: async (_tx, input) => {
        lookups.push(input.runId);
        if (state.agents.find((row) => row.id === input.agentId)?.revokedAt) return null;
        stopped.push(input);
        return `delivery-${input.runId}`;
      },
      persistAgentWebhookEvent: noop,
      publishAgentWebhookDeliveries: async (ids) => { published.push(...ids); },
    } },
  };
}

function matchRun(run, where, agents) {
  if (!where) return true;
  if (where.OR && !where.OR.some((branch) => matchRun(run, branch, agents))) return false;
  if ((where.id !== undefined && run.id !== where.id) || (where.agentId !== undefined && run.agentId !== where.agentId)) return false;
  if (where.taskId !== undefined && (where.taskId && typeof where.taskId === "object" && "not" in where.taskId ? run.taskId === where.taskId.not : run.taskId !== where.taskId)) return false;
  if ((where.chatSessionId !== undefined && run.chatSessionId !== where.chatSessionId) || (where.status?.in && !where.status.in.includes(run.status)) || (typeof where.status === "string" && run.status !== where.status)) return false;
  if ((where.lastActivityAt?.gt && !(run.lastActivityAt > where.lastActivityAt.gt)) || (where.lastActivityAt?.lte && !(run.lastActivityAt <= where.lastActivityAt.lte))) return false;
  if (where.NOT?.agentId !== undefined && run.agentId === where.NOT.agentId) return false;
  const agentWhere = where.agent; if (!agentWhere || !("revokedAt" in agentWhere)) return true;
  const revokedAt = agents.find((row) => row.id === run.agentId)?.revokedAt ?? null;
  return !((agentWhere.revokedAt === null && revokedAt !== null) || (agentWhere.revokedAt?.not === null && revokedAt === null));
}

function createStore({ tasks = [], runs = [], leases = [], agents = [], assignees = [] } = {}) {
  const state = { tasks, runs, leases, agents, assignees, activities: [] };
  const prisma = {
    $transaction: async (cb) => cb(prisma),
    project: { findFirst: async () => ({ id: 15, section: [] }) }, section: { findMany: async () => [] }, taskSectionEvent: { create: async () => ({}) }, comment: { create: async () => ({}) },
    assignees: { deleteMany: async ({ where }) => { const n = state.assignees.length; state.assignees = state.assignees.filter((r) => !(r.taskId === where.taskId && (where.agentId?.not === null ? r.agentId != null : true))); return { count: n - state.assignees.length }; } },
    task: {
      findFirst: async ({ where }) => state.tasks.find((r) => r.id === where.id) ?? null,
      updateMany: async ({ where, data }) => { const m = state.tasks.filter((r) => r.id === where.id && (!where.section || r.section === where.section) && (!where.status || r.status === where.status)); m.forEach((r) => Object.assign(r, data)); return { count: m.length }; },
      findMany: async ({ where }) => state.tasks.filter((r) => {
        if (where.status && r.status !== where.status) return false;
        const lease = state.leases.find((l) => l.taskId === r.id);
        if (where.taskLease?.isNot?.expiresAt?.gt && lease && lease.expiresAt > where.taskLease.isNot.expiresAt.gt) return false;
        const aNone = where.assignees?.none;
        if (aNone) {
          const clauses = Array.isArray(aNone.AND) ? aNone.AND : [aNone];
          if (state.assignees.filter((a) => a.taskId === r.id).some((a) => clauses.every((c) => (c.agentId?.not === null ? a.agentId != null : true) && (c.NOT?.agentId !== undefined ? a.agentId !== c.NOT.agentId : true)))) return false;
        }
        return !(where.agentRuns?.none && state.runs.filter((run) => run.taskId === r.id).some((run) => matchRun(run, where.agentRuns.none, state.agents)));
      }),
    },
    agent: {
      findFirst: async ({ where }) => state.agents.find((r) => r.id === where.id && (where.userId === undefined || r.userId === where.userId)) ?? null, findUniqueOrThrow: async ({ where }) => state.agents.find((r) => r.id === where.id),
      update: async ({ where, data }) => { const r = state.agents.find((c) => c.id === where.id); Object.assign(r, data, { runtimeGeneration: (r.runtimeGeneration ?? 1) + 1 }); return r; },
      updateMany: async ({ where, data }) => { const m = state.agents.filter((r) => r.id === where.id && (where.userId === undefined || r.userId === where.userId) && (where.revokedAt === null ? r.revokedAt === null : true)); m.forEach((r) => Object.assign(r, data, { runtimeGeneration: (r.runtimeGeneration ?? 1) + 1 })); return { count: m.length }; },
    },
    agentRun: {
      create: async ({ data }) => { const r = { stoppedById: null, ...data }; state.runs.push(r); return r; }, createMany: async ({ data }) => { const r = { stoppedById: null, ...data[0] }; if (state.runs.some((x) => x.agentId === r.agentId && x.taskId === r.taskId && ["ACTIVE", "STALE"].includes(x.status))) return { count: 0 }; state.runs.push(r); return { count: 1 }; },
      findFirst: async ({ where }) => { const r = state.runs.find((c) => matchRun(c, where, state.agents)); return r ? { ...r, agent: { user: { id: 6, email: "owner@example.test", displayName: "Owner", photoURL: null } }, task: { id: r.taskId, userId: 6, projectId: 15 }, chatSession: null } : null; },
      findMany: async ({ where }) => state.runs.filter((r) => matchRun(r, where, state.agents)).map((r) => { const task = state.tasks.find((t) => t.id === r.taskId); return { ...r, task: task ? { projectId: task.projectId, ticketNumber: task.ticketNumber, title: task.title } : null }; }),
      updateMany: async ({ where, data }) => { const m = state.runs.filter((r) => matchRun(r, where, state.agents)); m.forEach((r) => Object.assign(r, data)); return { count: m.length }; },
    },
    agentRunActivity: {
      create: async ({ data }) => { const r = { selectedValue: null, selectedLabel: null, selectedAt: null, selectedById: null, options: null, ...data }; state.activities.push(r); return r; },
      findFirst: async ({ where }) => state.activities.find((a) => a.idempotencyKey === where.idempotencyKey) ?? null,
      findUnique: async ({ where }) => state.activities.find((a) => (where.id ? a.id === where.id : a.runId === where.runId_idempotencyKey.runId && a.idempotencyKey === where.runId_idempotencyKey.idempotencyKey)) ?? null,
    },
    taskLease: { deleteMany: async ({ where }) => { const n = state.leases.length; state.leases = state.leases.filter((r) => r.agentId !== where.agentId); return { count: n - state.leases.length }; } },
  };
  return { state, prisma };
}

const makeTask = (id, extra = {}) => ({ id, ticketNumber: `HTPR-${id}`, title: `Task ${id}`, section: "Bugs", status: "Normal", projectId: 15, userId: 6, waitingOnUserId: null, blockerCommentId: null, priority: null, dueDate: null, createdAt: new Date(Date.now() - 10 * HOUR + id * 1000), taskLabels: [], relatedFromTasks: [], relatedToTasks: [], ...extra });

function loadNextRoute(prisma, callerAgentId = AGENT_B) {
  const { GET } = loadModule("src/lib/mcp/operations/tasks/next/operation.ts", {
    "next/server": jsonRes, "@/lib/prisma": { default: prisma }, "@/lib/mcp/operationCrashReport": { reportMcpOperationCrash: noop },
    "@/lib/mcp/routeWrapper": { wrapMcpRoute: (fn) => fn, checkMcpRouteRateLimit: async () => null, validateMcpRouteAuth: async () => ({ user: { id: 6 }, agentId: callerAgentId, teamScope: null }) },
    "@/lib/api/refusal": { refusalOf: () => null, refusalResponse: () => null }, "@/lib/mcp/tasks/priorityScore": { priorityScore: () => 0 }, "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_u, rows) => rows }, "@/utils/controllers/notifications/inboxZero": { loadDoneTitlesByProject: async () => new Map([[15, new Set(["done"])]]) },
  });
  return async () => (await GET({ nextUrl: { searchParams: new URLSearchParams({ project_id: "15" }) } })).body.tasks.map((r) => r.id);
}

test("routine agent log comments keep tickets pickable, preserve live runs, and close zombie runs", async () => {
  const now = Date.now();
  const { state, prisma } = createStore({
    agents: [{ id: AGENT_A, userId: 6, revokedAt: null }, { id: AGENT_B, userId: 6, revokedAt: null }], tasks: [makeTask(101), makeTask(102), makeTask(103)],
    runs: [{ id: "live-102", agentId: AGENT_A, taskId: 102, chatSessionId: null, trigger: "RUNTIME", status: "ACTIVE", createdAt: new Date(now - 600_000), lastActivityAt: new Date(now - 600_000) }, { id: "zombie-103", agentId: AGENT_A, taskId: 103, chatSessionId: null, trigger: "RUNTIME", status: "ACTIVE", createdAt: new Date(now - 8 * HOUR), lastActivityAt: new Date(now - 8 * HOUR) }],
  });
  const outbox = webhookOutbox(state);
  const { writeAgentLogEntry } = loadModule("src/lib/mcp/operations/comments/agentLog.ts", {
    ...FLAGS, "@/lib/prisma": { default: prisma }, "@/lib/auth/agentScope": { agentScopeEnforced: () => false, recordAgentBoardScopeMiss: () => {} }, "@/lib/mcp/tasks/agentMutationFence": { lockAgentMutationFence: noop, lockTaskTeamScope: noop },
    "@/lib/agentStatus/boardRefresh": { refreshBoardForAgentRun: noop }, "@/lib/realtime/server": { AGENT_CHAT_EVENT: "agent-chat:changed", broadcast: noop, broadcastTaskComment: noop, userChannel: (id) => `user-${id}` },
    "@/lib/agents/chatContentScope": { chatContentScopeWhere: async () => ({}) }, "@/lib/auth/getSessionUser": { getSessionUser: async () => null }, ...outbox.stub,
    "@/lib/agents/chatBroadcast": { broadcastChatSession: noop }, "@/lib/mcp/auth": { validateMcpAuth: async () => null }, "@/utils/helperFunctions/toStoredHtml": { toStoredHtml: (v) => v }, "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
  });
  const principal = { userId: 6, agentId: AGENT_A, teamScope: null, displayName: "Runner A", source: "agent" };
  for (const [taskId, text] of [[101, "Checked status"], [102, "Still working"], [103, "Follow-up note"]]) assert.equal((await writeAgentLogEntry({ principal, taskId, text, idempotencyKey: null })).status, "written");
  assert.deepEqual([state.runs.find((r) => r.taskId === 101).status, state.runs.find((r) => r.id === "live-102").status, state.runs.find((r) => r.id === "zombie-103").status], ["DONE", "ACTIVE", "STOPPED"]);
  const zombie = state.runs.find((r) => r.id === "zombie-103");
  assert.ok(zombie.lastActivityAt.getTime() >= now);
  assert.deepEqual(outbox.stopped.map((event) => [event.runId, event.agentId, event.taskId, event.projectId, event.ticketNumber, event.actor.userId, event.run.status]), [["zombie-103", AGENT_A, 103, 15, "HTPR-103", null, "stopped"]]);
  assert.deepEqual(outbox.published, ["delivery-zombie-103"]);
  assert.deepEqual(await loadNextRoute(prisma, AGENT_B)(), [101, 103]);
});

test("abandoned-work sweep closes released runs and expires stale and revoked runs cleanly", async () => {
  const now = Date.now(), oldAt = new Date(now - 8 * HOUR), freshAt = new Date(now - 600_000);
  const { state, prisma } = createStore({
    agents: [{ id: AGENT_A, userId: 6, revokedAt: null }, { id: AGENT_B, userId: 6, revokedAt: null }, { id: AGENT_C, userId: 6, revokedAt: oldAt }],
    tasks: [makeTask(201, { section: "In Progress" }), makeTask(202), makeTask(203), makeTask(204)], assignees: [{ taskId: 201, userId: 6, agentId: AGENT_A }],
    runs: [{ id: "run-201", agentId: AGENT_A, taskId: 201, status: "ACTIVE", lastActivityAt: oldAt }, { id: "run-202", agentId: AGENT_A, taskId: 202, status: "STALE", lastActivityAt: oldAt }, { id: "run-203", agentId: AGENT_A, taskId: 203, status: "ACTIVE", lastActivityAt: freshAt }, { id: "run-204", agentId: AGENT_C, taskId: 204, status: "ACTIVE", lastActivityAt: freshAt }].map((run) => ({ chatSessionId: null, trigger: "RUNTIME", createdAt: oldAt, stoppedById: null, ...run })),
  });
  const snap = { id: 201, projectId: 15, section: "In Progress", status: "Normal", userId: 6, sectionChangedAt: oldAt.toISOString(), createdAt: oldAt.toISOString(), lastCommentAt: null, lastRunAt: oldAt.toISOString(), liveLeaseAt: null, assignees: [{ userId: 6, agentId: AGENT_A, assignedAt: oldAt.toISOString() }], pullRequests: [], comments: [], sectionEvents: [{ from: "Bugs", to: "In Progress", at: oldAt.toISOString() }], labels: ["bug"], recentAlerts: 0 };
  prisma.$queryRaw = async (q) => { const sql = Array.isArray(q?.strings) ? q.strings.join("?") : String(q); if (sql.includes('FROM "Section"')) return [{ id: 10, projectId: 15, title: "Bugs" }, { id: 11, projectId: 15, title: "In Progress" }]; if (sql.includes("AS n FROM")) return [{ n: 3 }]; return q?.values?.includes(201) || q?.values?.includes(15) ? [snap] : []; };
  const outbox = webhookOutbox(state);
  const { sweepAbandonedWork } = loadModule("src/lib/abandonedWork/sweep.ts", { ...FLAGS, ...outbox.stub, "@/lib/prisma": { default: prisma }, "@/lib/mcp/tasks/agentMutationFence": { lockAgentMutationFence: noop }, "@/lib/realtime/server": { broadcastBoardChange: noop, broadcastTaskChange: noop } });
  assert.equal((await sweepAbandonedWork({ dryRun: true })).expiredRuns, 0);
  assert.deepEqual([outbox.stopped, outbox.published], [[], []]);
  const swept = await sweepAbandonedWork();
  assert.deepEqual([swept.boards[0].released, swept.expiredRuns], [1, 2]);
  for (const id of ["run-201", "run-202", "run-204"]) assert.ok(state.runs.find((r) => r.id === id).lastActivityAt.getTime() >= now);
  assert.equal(state.runs.find((r) => r.id === "run-203").lastActivityAt, freshAt);
  assert.deepEqual(outbox.stopped.map((event) => [event.runId, event.agentId, event.taskId, event.projectId, event.ticketNumber, event.actor.userId, event.run.status]), [["run-201", AGENT_A, 201, 15, "HTPR-201", null, "stopped"], ["run-202", AGENT_A, 202, 15, "HTPR-202", null, "stopped"]]);
  assert.deepEqual(outbox.published, ["delivery-run-201", "delivery-run-202"]);
  assert.deepEqual(state.runs.map((r) => [r.id, r.status]), [["run-201", "STOPPED"], ["run-202", "STOPPED"], ["run-203", "ACTIVE"], ["run-204", "STOPPED"]]);
  assert.deepEqual(await loadNextRoute(prisma, AGENT_B)(), [201, 202, 204]);
});

test("revoking an agent via MCP or settings closes open runs and clears live task leases", async () => {
  const now = Date.now(), futureLease = new Date(now + 15 * 60_000);
  const { state, prisma } = createStore({
    agents: [{ id: AGENT_A, userId: 6, displayName: "A", photoURL: null, revokedAt: null, mcpTokenHash: "h", mcpTokenJti: "j", runtimeGeneration: 1 }, { id: AGENT_C, userId: 6, displayName: "C", photoURL: null, revokedAt: null, mcpTokenHash: "h", mcpTokenJti: "j", runtimeGeneration: 1 }],
    tasks: [makeTask(301), makeTask(302)], leases: [{ taskId: 301, agentId: AGENT_A, expiresAt: futureLease }, { taskId: 302, agentId: AGENT_C, expiresAt: futureLease }],
    runs: [{ id: "run-301", agentId: AGENT_A, taskId: 301, status: "ACTIVE", lastActivityAt: new Date(now - 60_000) }, { id: "run-302", agentId: AGENT_C, taskId: 302, status: "STALE", lastActivityAt: new Date(now - 60_000) }].map((run) => ({ chatSessionId: null, trigger: "RUNTIME", createdAt: new Date(now - HOUR), stoppedById: null, ...run })),
  });
  const outbox = webhookOutbox(state);
  const pickNext = loadNextRoute(prisma, AGENT_B);
  assert.deepEqual(await pickNext(), []);
  const authStub = { agentTokenCredentialFields: () => ({ mcpTokenHash: null, mcpTokenJti: null }), checkMcpRateLimit: async () => null, validateManagementOrSessionAuth: async () => null, validateMcpAuth: async () => null, agentTokenMatchesStored: () => false, createMcpToken: () => "tok" };
  const { revokeAgentForUser } = loadModule("src/lib/mcp/agents/revoke.ts", { ...FLAGS, ...outbox.stub, "@/lib/prisma": { default: prisma }, "@/lib/mcp/managementPermissions": { hasManagementWritePermission: () => true }, "@/lib/mcp/managementKeyTeamScope": { agentWithinTeamWhere: () => ({}) }, "next/server": jsonRes, "@/lib/mcp/auth": authStub });
  assert.equal((await revokeAgentForUser({ json: async () => ({ agent_id: AGENT_A }) }, { id: 6 })).status, 200);
  assert.deepEqual([state.runs.find((r) => r.id === "run-301").status, state.leases.some((l) => l.agentId === AGENT_A), await pickNext()], ["STOPPED", false, [301]]);
  const { PATCH } = loadModule("src/app/api/agents/[agentId]/route.ts", {
    ...FLAGS, ...outbox.stub, "@/lib/prisma": { default: prisma }, "@/lib/auth/agentScope": { withAgentScopeRequest: (_r, fn) => fn() }, "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6, agentId: null }) }, "@/lib/auth/agentTeamScope": { resolveAgentTeamScope: async () => null },
    "@/lib/mcp/auth": authStub, "@/lib/agents/slug": { looksLikeAgentId: () => true }, "@/lib/agents/runtimeState": { clearAgentRuntimeSnapshot: noop, classifyRuntimeHealth: () => "offline", filterRuntimeSnapshotToBoards: () => null, MAX_RUNTIME_QUEUE_ITEMS: 50, readAgentRuntimeSnapshot: async () => null, selectAgentOperationsQueue: () => [] },
    "@/lib/agents/ownedSlugs": { ownedAgentSlugs: async () => new Map(), resolveOwnedAgent: async () => null }, "@/lib/agents/working": { workingOnByAgent: async () => new Map() }, "@/lib/agents/poolScope": { agentPoolScope: () => null },
    "@/lib/agents/boardAccess": { buildAgentBoardAccess: async () => [] }, "@/lib/agents/crossTeam": { crossTeamAgentsEnabled: async () => false, ownerTeamWhere: () => ({}) }, "@/lib/agents/visibility": { isVisibilityOnlyBody: () => false, setOwnedAgentVisibility: async () => ({ ok: true }) },
    "@/lib/mcp/agents/ownedAgents": { deleteOwnedAgent: async () => null }, "@/utils/controllers/agents/changeTeamAgentRole": { changeTeamAgentRole: async () => ({ ok: true }) }, "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/aiModelOptions": { getAiModelOptionById: () => null }, "@/lib/nativeAgent/modelPin": { UNPINNABLE_MODEL_OPTION_IDS: new Set() }, "next/server": { NextRequest, ...jsonRes },
  });
  const patchAgent = (body) => PATCH(new NextRequest(`https://app.hypertask.ai/api/agents/${AGENT_C}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ agentId: AGENT_C }) });
  const agentC = state.agents.find((row) => row.id === AGENT_C);
  assert.equal((await patchAgent({ revoke: true })).status, 400);
  assert.equal(agentC.revokedAt, null);
  assert.equal((await patchAgent({ revoked: true })).status, 200);
  const revokedAt = agentC.revokedAt;
  assert.ok(revokedAt instanceof Date);
  assert.equal((await patchAgent({ revoke: true })).status, 400);
  assert.equal(agentC.revokedAt, revokedAt);
  assert.deepEqual([state.runs.find((r) => r.id === "run-302").status, state.leases.some((l) => l.agentId === AGENT_C), await pickNext()], ["STOPPED", false, [301, 302]]);
  for (const run of state.runs) assert.ok(run.lastActivityAt.getTime() >= now && run.stoppedById === null);
  assert.deepEqual([outbox.lookups, outbox.published], [[], []]);
});

test("work queue pickup ignores expired and revoked runs in MCP next and hypertask_next_tasks", async () => {
  const now = Date.now();
  const { prisma } = createStore({
    agents: [{ id: AGENT_A, userId: 6, revokedAt: null }, { id: AGENT_B, userId: 6, revokedAt: null }, { id: AGENT_C, userId: 6, revokedAt: new Date(now - HOUR) }],
    tasks: [makeTask(401), makeTask(402), makeTask(403), makeTask(404), makeTask(405)],
    runs: [{ id: "r1", agentId: AGENT_A, taskId: 401, status: "ACTIVE", lastActivityAt: new Date(now - 600_000) }, { id: "r2", agentId: AGENT_A, taskId: 402, status: "ACTIVE", lastActivityAt: new Date(now - 7 * HOUR) }, { id: "r3", agentId: AGENT_C, taskId: 403, status: "ACTIVE", lastActivityAt: new Date(now - 600_000) }, { id: "r4", agentId: AGENT_B, taskId: 404, status: "ACTIVE", lastActivityAt: new Date(now - 600_000) }, { id: "r5", agentId: AGENT_A, taskId: 405, status: "DONE", lastActivityAt: new Date(now - 600_000) }],
  });
  assert.deepEqual(await loadNextRoute(prisma, AGENT_B)(), [402, 403, 404, 405]);
  const { createNextTasksTool } = loadModule("src/lib/ai/tools/nextTasks.ts", {
    ai: { tool: (d) => d }, "@/lib/prisma": { default: prisma }, "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) }, "@/app/api/ai/chat/stream/bulkTools": { buildLimitedScanMetadata: () => ({ truncated: false }) },
    "@/lib/mcp/tasks/priorityScore": { priorityScore: () => 0 }, "@/utils/controllers/notifications/inboxZero": { loadDoneTitlesByProject: async () => new Map([[15, new Set(["done"])]]) }, "@/lib/ai/tools/execution": { withToolErrors: (fn) => fn },
    "@/lib/ai/tools/helpers": { sanitizeForJson: (v) => v }, "@/lib/mcp/tasks/previousTicketNumbers": { nameMovedTicketKeys: async (_u, rows) => rows },
  });
  assert.deepEqual((await createNextTasksTool({ user: { id: 6 }, actingAgentId: AGENT_B, sendStatus: () => {} }).hypertask_next_tasks.execute({ project_id: 15, limit: 10, exclude_blocked: false })).tasks.map((r) => r.id), [402, 403, 404, 405]);
});
