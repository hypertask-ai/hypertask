const test = require("node:test");
const assert = require("node:assert/strict");
const { loadModule } = require("./helpers/loadModule.cjs");
const { NextRequest } = require("next/server");

const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("agent detail GET runs wave 1 and wave 2 reads concurrently with identical response", async () => {
  const started = [];
  const gates = { comment: deferred(), working: deferred(), accessible: deferred(), member: deferred(), crossTeam: deferred(), snapshot: deferred(), eligible: deferred(), counts: deferred(), grouped: deferred() };
  const projectCalls = [];
  const memberCalls = [];
  const agent = {
    id: "agent-1", displayName: "Agent", visibility: "PRIVATE", photoURL: null, createdAt: new Date("2026-01-01"), revokedAt: null, archivedAt: null, userId: 9, permissions: {}, runtimeType: "EXTERNAL", prompt: null, modelOptionId: null, heartbeatAt: null, mcpTokenJti: null, runtimeGeneration: 1, credentialTeamId: null, credentialTeamAccessBinding: null, crossTeamHomeTeamId: null, crossTeamAccessGranted: false,
    members: [{ project: { id: 15, name: "Board", title: "Board", team: { id: "team", title: "Team" } } }],
  };
  const snapshot = { sourceSections: [{ boardId: 15, section: "Todo" }], scopeLabel: "POOL", processedTickets: [{ boardId: 15, ticket: "HTPR-1" }], queue: [] };
  let countIndex = 0;
  const db = {
    agent: { findFirst: async () => agent },
    comment: { aggregate: () => { started.push("comment"); return gates.comment.promise; } },
    project: { findMany: (args) => { projectCalls.push(args); const key = args.select?.team ? "accessible" : "eligible"; started.push(key); return gates[key].promise; } },
    member: { findMany: (args) => { memberCalls.push(args); started.push("member"); return gates.member.promise; } },
    task: { count: () => { const idx = countIndex++; started.push("count"); return gates.counts.promise.then((values) => values[idx]); }, groupBy: (args) => { projectCalls.push(args); started.push("groupBy"); return gates.grouped.promise; } },
  };
  const route = loadModule("src/app/api/agents/[agentId]/route.ts", {
    "@/lib/auth/agentTeamScope": {}, "@/lib/auth/agentScope": { withAgentScopeRequest: (_req, run) => run() }, "@/utils/controllers/agents/changeTeamAgentRole": {},
    "@/lib/prisma": { default: db }, "@/lib/mcp/auth": {}, "@/lib/aiModelOptions": {}, "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/lib/nativeAgent/modelPin": { UNPINNABLE_MODEL_OPTION_IDS: new Set() },
    "@/lib/agents/working": { workingOnByAgent: () => { started.push("working"); return gates.working.promise; } },
    "@/lib/agents/ownedSlugs": { ownedAgentSlugs: async () => new Map(), resolveOwnedAgent: async () => ({ id: agent.id, slug: "agent-1" }) },
    "@/lib/agents/slug": { looksLikeAgentId: () => false }, "@/lib/agents/poolScope": { agentPoolScope: () => ({ sourceScopeWhere: {}, eligiblePoolWhere: {}, assignedWhere: {} }) },
    "@/lib/agents/runtimeState": { classifyRuntimeHealth: () => "online", clearAgentRuntimeSnapshot: async () => {}, filterRuntimeSnapshotToBoards: (value) => value, MAX_RUNTIME_QUEUE_ITEMS: 5, readAgentRuntimeSnapshot: () => { started.push("snapshot"); return gates.snapshot.promise; }, selectAgentOperationsQueue: () => ({ source: "runtime", queue: [] }) },
    "@/lib/mcp/agents/ownedAgents": {}, "@/lib/agents/boardAccess": { buildAgentBoardAccess: (boards) => boards.map((board) => ({ ...board, member: true })) },
    "@/lib/agents/crossTeam": { crossTeamAgentsEnabled: () => { started.push("crossTeam"); return gates.crossTeam.promise; }, ownerTeamWhere: () => ({}) },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 9, agentId: null }) }, "@/lib/agents/visibility": {},
  });
  const pending = route.GET(new NextRequest("https://app.hypertask.ai/api/agents/agent-1"), { params: Promise.resolve({ agentId: agent.id }) });
  await settle();
  assert.deepEqual([...started].sort(), ["accessible", "comment", "crossTeam", "member", "snapshot", "working"]);
  assert.equal(projectCalls[0].relationLoadStrategy, "join");
  assert.equal(memberCalls[0].relationLoadStrategy, "join");
  gates.comment.resolve({ _max: { createdAt: null } });
  gates.working.resolve(new Map());
  gates.accessible.resolve([{ id: 15, name: "Board", title: "Board", team: { id: "team", title: "Team" } }]);
  gates.member.resolve([{ project: { teamId: "team" } }]);
  gates.crossTeam.resolve(true);
  gates.snapshot.resolve(snapshot);
  await settle();
  assert.deepEqual(started.slice(6), ["eligible", "count", "count", "count", "count", "count", "count", "groupBy"]);
  assert.deepEqual(projectCalls[1].select, { id: true });
  gates.eligible.resolve([{ id: 15 }]);
  gates.counts.resolve([1, 2, 3, 4, 5, 6]);
  gates.grouped.resolve([{ projectId: 15, section: "Todo", _count: { _all: 7 } }]);
  const response = await pending;
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.deepEqual(body.agent.boards, [{ id: 15, name: "Board", teamId: "team", teamName: "Team" }]);
  assert.deepEqual(body.agent.operations.sourceBreakdown, [{ boardId: 15, section: "Todo", eligible: 7 }]);
  assert.deepEqual(body.agent.operations.counts, { sourceTotal: 1, eligiblePool: 6, workerQueue: 0, assigned: 2, unowned: 3, specialistOwned: 4, processedUnowned: 5, directMentions: 0 });
});

const loadTeams = (db) => loadModule("src/utils/controllers/teams/getAll.ts", {
  "@/lib/prisma": { default: db },
  "@/models/model": {},
  "@/lib/db/softDeleteReads": { VISIBLE_ROW_STATUS: "Normal" },
}).default;

test("teams getAll overlaps waves, skips empty participating query, and keeps response shape", async () => {
  const started = [];
  const gates = { owner: deferred(), member: deferred(), owned: deferred(), participating: deferred() };
  const calls = {};
  const db = {
    googleAccount: { findFirst: (args) => { calls.owner = args; started.push("owner"); return gates.owner.promise; } },
    member: { findMany: (args) => { calls.member = args; started.push("member"); return gates.member.promise; } },
    team: { findMany: (args) => { const key = args.where.googleAccountId ? "owned" : "participating"; calls[key] = args; started.push(key); return gates[key].promise; } },
  };
  const pending = loadTeams(db)(9);
  await settle();
  assert.deepEqual([...started].sort(), ["member", "owner"]);
  assert.deepEqual(calls.owner, { where: { userId: 9 }, select: { id: true } });
  assert.deepEqual(calls.member, { select: { projectId: true }, where: { userId: 9, agentId: null } });
  gates.owner.resolve({ id: "acct" });
  gates.member.resolve([{ projectId: 15 }, { projectId: 16 }]);
  await settle();
  assert.deepEqual([...started].sort(), ["member", "owned", "owner", "participating"]);
  assert.equal(calls.owned.where.googleAccountId, "acct");
  assert.deepEqual(calls.participating.where.projects.some.id.in, [15, 16]);
  const owned = [{ id: "owned-team" }];
  const joined = [{ id: "joined-team" }];
  gates.owned.resolve(owned);
  gates.participating.resolve(joined);
  assert.deepEqual(await pending, { status: 200, json: [...owned, ...joined] });

  const startedEmpty = [];
  const emptyGates = { owner: deferred(), member: deferred(), owned: deferred() };
  const teamCalls = [];
  const emptyPending = loadTeams({
    googleAccount: { findFirst: () => { startedEmpty.push("owner"); return emptyGates.owner.promise; } },
    member: { findMany: () => { startedEmpty.push("member"); return emptyGates.member.promise; } },
    team: { findMany: (args) => { startedEmpty.push("owned"); teamCalls.push(args); return emptyGates.owned.promise; } },
  })(9);
  await settle();
  emptyGates.owner.resolve({ id: "acct" });
  emptyGates.member.resolve([]);
  await settle();
  assert.deepEqual(startedEmpty, ["owner", "member", "owned"]);
  assert.equal(teamCalls.length, 1);
  emptyGates.owned.resolve([{ id: "only" }]);
  assert.deepEqual(await emptyPending, { status: 200, json: [{ id: "only" }] });
});
