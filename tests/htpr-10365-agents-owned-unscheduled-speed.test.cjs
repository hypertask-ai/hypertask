const test = require("node:test");
const assert = require("node:assert/strict");
const { NextRequest } = require("next/server");
const { load } = require("./task-route-loader.cjs");
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };

test("ensureDefaultAgentsOnAccessibleTeams starts board, team and agent lookups in parallel", async () => {
  const events = [], checked = [];
  const boards = deferred(), teams = deferred(), agents = deferred();
  const tx = {
    $queryRaw: async () => [{ lock_result: "t" }],
    agent: { findFirst: async () => null, create: async () => ({ id: "created-agent" }) },
    member: { create: async ({ data }) => data },
  };
  const db = {
    project: { findMany: () => { events.push("project"); return boards.promise; }, findFirst: async () => ({ id: 15 }) },
    team: { findMany: () => { events.push("team"); return teams.promise; } },
    agent: { findMany: () => { events.push("agent"); return agents.promise; }, findFirst: async ({ where }) => { checked.push(where.members.some.project.teamId); return null; } },
    $transaction: async (fn) => fn(tx),
  };
  const { ensureDefaultAgentsOnAccessibleTeams } = load("src/utils/controllers/agents/ensureDefaultTeamAgent.ts", { "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) } });
  const run = ensureDefaultAgentsOnAccessibleTeams(7, db);
  await tick();
  assert.deepEqual(events, ["project", "team", "agent"]);
  boards.resolve([{ teamId: "covered" }, { teamId: "uncovered" }]);
  teams.resolve([{ id: "covered" }, { id: "uncovered" }]);
  agents.resolve([{ members: [{ project: { teamId: "covered" } }] }]);
  assert.equal(await run, 1);
  assert.deepEqual(checked, ["uncovered"]);
});

test("owned route starts independent reads eagerly and keeps the response shape", async () => {
  const events = [], raws = [];
  const owner = deferred(), slugs = deferred(), agents = deferred(), comments = deferred();
  const agent = {
    id: "native-1", displayName: "Native", visibility: "Public", photoURL: null, prompt: "hi", modelOptionId: "m1",
    createdAt: new Date("2026-10-01T00:00:00.000Z"), revokedAt: null, archivedAt: null, heartbeatAt: null,
    permissions: { postsToImportant: false }, runtimeType: "NATIVE", byokApiKeys: [],
    members: [{ project: { id: 15, name: "Board", title: "Board title", team: { id: "team-1", title: "Team" } } }],
  };
  const db = {
    $queryRaw: (strings) => {
      const pending = deferred(); raws.push(pending);
      events.push(strings.join("").includes('MAX(m."createdAt")') ? "raw.lastChat" : "raw.unread");
      return pending.promise;
    },
    agent: { findMany: () => { events.push("agents"); return agents.promise; } },
    comment: { groupBy: () => { events.push("comments"); return comments.promise; } },
    notification: { findMany: (args) => {
      assert.deepEqual(args.where.fromAgentId, { in: ["native-1"] });
      return { then: (resolve, reject) => { events.push("notices"); return Promise.resolve([{ fromAgentId: "native-1", message: "MARKER:x" }]).then(resolve, reject); } };
    } },
  };
  const route = load("src/app/api/agents/owned/route.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 77 }) },
    "@/lib/flags": { isOwnerOrQaUserId: () => { events.push("owner"); return owner.promise; } },
    "@/utils/controllers/agents/ensureDefaultTeamAgent": { ensureDefaultAgentsOnAccessibleTeams: async () => { events.push("seed"); return 0; } },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: async () => { events.push("haiku"); return true; } },
    "@/lib/agents/ownedSlugs": { ownedAgentSlugs: () => { events.push("slugs"); return slugs.promise; } },
    "@/lib/agents/working": { workingOnByAgent: () => { events.push("working"); return Promise.resolve(new Map([["native-1", { ticket: "HTPR-1" }]])); } },
    "@/lib/agents/maskAgentProviderKey": { maskAgentProviderKey: () => null },
    "@/lib/aiAllowancePolicy": { aiAllowancePeriod: () => ({ startDate: "2026-10-01", key: "2026-10" }), parseAllowanceTeamStamp: () => "team-1" },
    "@/app/api/ai/_lib/heartbeatExecution": { heartbeatAllowanceNoticeId: () => "notice" },
    "@/lib/nativeAgent/agentMessageEnvelope": { agentMessageMarker: () => "MARKER" },
    "@/lib/aiModelOptions": { getAiModelOptionById: () => null },
  });
  const responsePromise = route.GET(new NextRequest("https://example.test/api/agents/owned"));
  await tick();
  assert.deepEqual(events.slice(0, 4), ["raw.unread", "raw.lastChat", "haiku", "owner"]);
  owner.resolve(true);
  await tick();
  assert.ok(events.includes("seed"));
  assert.ok(events.indexOf("slugs") < events.indexOf("agents"));
  slugs.resolve(new Map([["native-1", "native-slug"]]));
  agents.resolve([agent]);
  await tick();
  assert.deepEqual(events.slice(-3), ["working", "notices", "comments"]);
  comments.resolve([{ agentId: "native-1", _max: { createdAt: new Date("2026-10-20T00:00:00.000Z") } }]);
  raws[0].resolve([{ agentId: "native-1", unread: 3n }]);
  raws[1].resolve([{ agentId: "native-1", lastMessageAt: new Date("2026-10-28T12:00:00.000Z") }]);
  const response = await responsePromise;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    agents: [{
      id: "native-1", displayName: "Native", visibility: "Public", photoURL: null, prompt: "hi", modelOptionId: "m1",
      createdAt: "2026-10-01T00:00:00.000Z", revokedAt: null, archivedAt: null, heartbeatAt: null,
      runtimeType: "NATIVE", providerKey: null, slug: "native-slug",
      lastPostedAt: "2026-10-20T00:00:00.000Z", lastChatMessageAt: "2026-10-28T12:00:00.000Z",
      working: { ticket: "HTPR-1" }, unreadCount: 3, outOfTokens: true, postsToImportant: false,
      boards: [{ id: 15, name: "Board title", teamId: "team-1", teamName: "Team" }],
    }],
  });
});

test("unscheduled read stops on empty boards and joins task relations in both branches", async () => {
  const calls = [];
  let projects = [];
  const db = { project: { findMany: async () => projects }, task: { findMany: async (args) => { calls.push(args); return [{ id: 1 }]; } } };
  const route = load("src/lib/api/task-writes/unscheduled-read.ts", {
    "@/lib/prisma": { default: db },
    "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({}) },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, withAgentScopeRequest: (_request, run) => run(), prepareAgentScope: async () => {} },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 5 }) },
    "@/lib/auth/session": { SESSION_COOKIE: "session", verifySession: () => null },
  });
  const call = (query) => route.GET({ headers: new Headers(), url: "https://example.test/api/tasks/unscheduled", query, json: async () => query }, { userId: 5 });
  const empty = await call({});
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), []);
  assert.equal(calls.length, 0);
  projects = [{ id: 9 }];
  assert.equal((await call({ searchQuery: "term" })).status, 200);
  assert.equal((await call({})).status, 200);
  assert.deepEqual(calls.map((entry) => entry.relationLoadStrategy), ["join", "join"]);
  assert.equal(calls[0].where.OR[0].title.contains, "term");
  assert.deepEqual(calls[1].where.projectId, { in: [9] });
});

test("activity route joins task relations on all four task-selecting queries", async () => {
  const calls = [];
  const db = { agent: { findFirst: async () => ({ id: "agent-1" }) }, aiUsage: { findMany: async () => [] } };
  for (const model of ["comment", "taskEvidence", "decisionRequest", "taskSession"]) {
    db[model] = { findMany: async (args) => { calls.push([model, args.relationLoadStrategy]); return []; } };
  }
  const route = load("src/app/api/agents/[agentId]/activity/route.ts", {
    "@/lib/prisma": { default: db },
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 9 }) },
    "@/lib/auth/agentScope": { agentScopeEnforced: () => false, withAgentScopeRequest: (_request, run) => run() },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({}) },
  });
  const response = await route.GET(new NextRequest("https://example.test/api/agents/agent-1/activity"), { params: Promise.resolve({ agentId: "agent-1" }) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, items: [] });
  assert.deepEqual(calls, [["comment", "join"], ["taskEvidence", "join"], ["decisionRequest", "join"], ["taskSession", "join"]]);
});
