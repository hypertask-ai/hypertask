const test = require("node:test"); const assert = require("node:assert/strict"); const { load } = require("./task-route-loader.cjs");
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; }; const settle = () => new Promise((r) => setImmediate(r));
const waitFor = async (check, n) => { for (let i = 0; i < 30 && check().length < n; i += 1) await settle(); };
const response = () => { const result = { statusCode: 200, body: null }; const res = { status(c) { result.statusCode = c; return res; }, json(b) { result.body = b; return res; } }; return { res, result }; };
test("search values starts wave 1 reads together and dedupes recent people", async () => {
  const started = [], calls = {};
  const lazy = (name, value) => ({ then(res, rej) { started.push(name); return Promise.resolve(value).then(res, rej); } });
  const person = (id, displayName) => ({ id, displayName, email: `${displayName.toLowerCase()}@test`, members: [], tasks: [], assignees: [] });
  const prisma = {
    project: { findMany: async () => [{ id: 7, title: "Visible" }] },
    task: { findMany: (args) => { calls.task = args; return lazy("task", [{ userId: 5 }, { userId: 5 }, { userId: 9 }]); } },
    assignees: { findMany: (args) => { calls.assignees = args; return lazy("assignees", [{ userId: 9 }, { userId: 11 }]); } },
    user: {
      findMany: (args) => {
        const filter = args.where.AND?.[1];
        if (filter?.id?.in) { calls.recent = args; return lazy("recent", [person(5, "Alice")]); }
        if (filter?.OR?.[0]?.displayName?.equals !== undefined) { calls.exact = args; return lazy("exact", [{ id: 5, displayName: "Alice", email: "alice@test" }]); }
        if (args.where.AND?.[2]?.NOT) { calls.contains = args; return lazy("contains", [person(7, "Al")]); }
        calls.prefix = args;
        return lazy("prefix", []);
      },
    },
  };
  const handler = load("src/pages/api/search/values.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({ ownerId: 6 }) },
    "@/lib/prisma": { default: prisma },
  }).default;
  const { res, result } = response();
  await handler({ method: "GET", headers: {}, query: { operator: "from", value: "a", resolve: "Alice", boardId: "7" } }, res);
  assert.deepEqual(started.slice(0, 4), ["assignees", "prefix", "exact", "task"]);
  assert.ok(started.includes("recent") && started.includes("contains"));
  assert.deepEqual(calls.assignees.select, { userId: true }); assert.deepEqual(calls.assignees.where.task.projectId.in, [7]); assert.equal(calls.assignees.take, 100);
  assert.equal(calls.prefix.take, 100); assert.deepEqual(calls.prefix.orderBy, [{ displayName: "asc" }, { email: "asc" }, { id: "asc" }]); assert.equal(calls.prefix.where.AND[1].OR[0].displayName.startsWith, "a");
  assert.deepEqual(calls.exact.select, { id: true, displayName: true, email: true }); assert.deepEqual(calls.exact.orderBy, [{ displayName: "desc" }, { email: "desc" }]); assert.equal(calls.exact.take, 100); assert.equal(calls.exact.where.AND[1].OR[0].displayName.equals, "Alice");
  assert.deepEqual(calls.task.select, { userId: true }); assert.equal(calls.task.take, 100);
  assert.deepEqual(calls.recent.where.AND[1].id.in, [5, 9, 11]); assert.equal(calls.recent.take, 200); assert.equal(calls.contains.take, 100); assert.ok(calls.contains.where.AND[2].NOT);
  assert.equal(result.statusCode, 200); assert.equal(result.body.resolved, "Alice"); assert.deepEqual(result.body.candidates.map((item) => item.id).sort((a, b) => a - b), [5, 7]);
});
test("chat mention runs owner, agents, projects and tasks together on all and named branches", async () => {
  for (const param of ["all", "Board"]) {
    const started = [], calls = {}, owner = deferred(), agents = deferred(), projects = deferred(), tasks = deferred();
    const prisma = {
      project: {
        findMany: (args) => { if (args.select?.id && !args.select?.title) return Promise.resolve([{ id: 7 }]); started.push("projects"); calls.projects = args; return projects.promise; },
        findFirst: (args) => { started.push("owner"); calls.owner = args; return owner.promise; },
      },
      task: { findMany: (args) => { started.push("tasks"); calls.tasks = args; return tasks.promise; } },
    };
    const handler = load("src/pages/api/ai/chat/mention.ts", {
      "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
      "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
      "@/utils/controllers/projects/getAllIncludes": { projectContentAccessWhere: () => ({ ownerId: 6 }) },
      "@/lib/errors/reportError": { reportError: async () => {} },
      "@/lib/configs/http-status.config": { httpStatusConfig: { statusCodes: { 400: { userMessage: "bad" }, 405: { userMessage: "method" }, 500: { userMessage: "error" } } } },
      "@/lib/prisma": { default: prisma },
      "@/utils/controllers/agents/boardMembers": { getBoardAgentMembers: (projectId, userId) => { started.push("agents"); calls.agents = [projectId, userId]; return agents.promise; } },
      "@/utils/controllers/search/document": { turbopufferFetchMentionTasks: (query, projectIds, projectId) => { started.push("tasks"); calls.tasks = [query, projectIds, projectId]; return tasks.promise; } },
      "@/utils/helperFunctions/mentionSearch": { selectMentionAgents: (rows) => rows },
      "@/app/api/ai/_lib/aiErrorReport": { reportAiRequestError: async () => {} },
    }).default;
    const { res, result } = response();
    const pending = handler({ method: "GET", headers: {}, query: { param, projectId: "7" } }, res);
    await waitFor(() => started, 4);
    assert.deepEqual([...started].sort(), ["agents", "owner", "projects", "tasks"]);
    assert.equal(calls.owner.relationLoadStrategy, "join");
    assert.deepEqual(calls.owner.select, { owner: { select: { id: true, displayName: true } }, members: { select: { user: { select: { id: true, displayName: true } } } } });
    assert.deepEqual(calls.agents, [7, 6]);
    assert.deepEqual(calls.projects.select, param === "all" ? { id: true, title: true, uniqueIdentifier: true } : { id: true, title: true, uniqueIdentifier: true, status: true });
    if (param === "all") assert.deepEqual(calls.tasks.select, { id: true, title: true, uniqueIndex: true, projectId: true, ticketNumber: true, status: true });
    owner.resolve({ owner: { id: 1, displayName: "Board Owner" }, members: [{ user: { id: 2, displayName: "Other Member" } }] });
    agents.resolve([{ agent: { id: "agent-1", displayName: "Board Agent", photoURL: null } }]);
    projects.resolve([{ id: 7, title: "Board", uniqueIdentifier: "b", status: "Normal" }]);
    tasks.resolve(param === "all" ? [{ id: 9, title: "Task", uniqueIndex: 4, projectId: 7, ticketNumber: "HTPR-9", status: "Normal" }] : [{ id: 9, name: "Task", type: "task", index: 4, project_id: 7, ticketNumber: "HTPR-9", status: "Normal" }]);
    await pending;
    assert.equal(result.statusCode, 200);
    assert.deepEqual(result.body.map((item) => item.type), param === "all" ? ["projectHeading", "project", "taskHeading", "task", "agentHeading", "agent", "peopleHeading", "name", "name"] : ["projectHeading", "taskHeading", "task", "project", "agentHeading", "agent", "peopleHeading", "name"]);
  }
});
test("custom instruction GET overlaps haiku gate with joined instruction read", async () => {
  const started = []; let findArgs;
  const haiku = deferred(), find = deferred();
  const handler = load("src/pages/api/ai/project/customInstruction.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/utils/helperFunctions/multiPages": { validateIntegerParam: () => 15 },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({ ownerId: 6 }) },
    "@/lib/aiModelOptions": { getAiModelOptionById: (id) => ({ id, source: "test" }), getAiDefaultModelOptionForPlan: () => ({}), defaultAiModelOption: {} },
    "@/app/api/ai/_lib/byokKeys": { getAiDefaultModelContext: async () => ({}) },
    "@/app/api/ai/_lib/planGate": { haiku55ModelEnabled: () => { started.push("haiku"); return haiku.promise; } },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/app/api/ai/_lib/aiErrorReport": { reportAiRequestError: async () => {} },
    "@/lib/prisma": { default: { aI_Custom_Instructions: { findFirst: (args) => { started.push("findFirst"); findArgs = args; return find.promise; } } } },
  }).default;
  const { res, result } = response();
  const pending = handler({ method: "GET", headers: {}, query: { projectId: "15" } }, res);
  await waitFor(() => started, 2);
  assert.deepEqual([...started].sort(), ["findFirst", "haiku"]);
  assert.equal(findArgs.relationLoadStrategy, "join"); assert.equal(findArgs.where.projectId, 15); assert.deepEqual(findArgs.include, { attachments: true });
  haiku.resolve(true); find.resolve({ id: 1, projectId: 15, model_selected: "model-a", attachments: [] });
  await pending;
  assert.equal(result.statusCode, 200); assert.equal(result.body.model_selected, "model-a");
});
test("member and owner lookup joins with slim owner and member ids", async () => {
  const calls = [];
  const getMemberAndOwner = load("src/utils/controllers/getMemberAndOwnerForBoard.ts", {
    "@/lib/prisma": { default: { project: { findUnique: async (args) => { calls.push(args); return args.where.id === 999 ? null : { ownerId: 6, members: [{ userId: 1 }, { userId: 2 }] }; } } } },
  }).default;
  assert.deepEqual(await getMemberAndOwner(15), [6, 1, 2]);
  assert.equal(calls[0].relationLoadStrategy, "join"); assert.equal(Object.hasOwn(calls[0], "include"), false);
  assert.deepEqual(calls[0].select, { ownerId: true, members: { where: { agentId: null }, select: { userId: true } } });
  assert.equal(await getMemberAndOwner(999), "something went wrong");
});
test("team members list joins member rows without changing team or user reads", async () => {
  const calls = { team: [], memberTeam: [], user: [] };
  const { GET } = load("src/app/api/members/getAllTeamMembers/route.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/auth/desktopCliTokenUser": { logDesktopCliAuthorization: () => {} },
    "@/utils/controllers/teams/hasTeamMembershipAccess": { hasTeamMembershipAccess: async () => true },
    "@/lib/prisma": { default: {
      team: { findUnique: async (args) => { calls.team.push(args); return { googleAccount: { userId: 1 } }; } },
      member_Team: { findMany: async (args) => { calls.memberTeam.push(args); return [{ user: { id: 2, displayName: "Member" } }]; } },
      user: { findUnique: async (args) => { calls.user.push(args); return { id: 1, displayName: "Owner" }; } },
    } },
  });
  const reply = await GET(new Request("https://example.invalid/api/members/getAllTeamMembers?teamId=team-1"));
  assert.deepEqual(await reply.json(), { owner: { id: 1, displayName: "Owner" }, members: [{ id: 2, displayName: "Member" }] });
  assert.equal(reply.status, 200); assert.equal(calls.memberTeam.length, 1); assert.equal(calls.memberTeam[0].relationLoadStrategy, "join");
  assert.equal(Object.hasOwn(calls.team[0], "relationLoadStrategy"), false); assert.equal(Object.hasOwn(calls.user[0], "relationLoadStrategy"), false);
});
