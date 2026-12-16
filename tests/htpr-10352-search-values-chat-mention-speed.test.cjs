const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./task-route-loader.cjs");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function waitFor(check, count) {
  for (let i = 0; i < 30 && check().length < count; i += 1) await settle();
}

function response() {
  const result = { statusCode: 200, body: null };
  const res = {
    status(code) {
      result.statusCode = code;
      return res;
    },
    json(body) {
      result.body = body;
      return res;
    },
  };
  return { res, result };
}

test("search values starts assignee, prefix, exact and task reads together and dedupes recent ids", async () => {
  const starts = [];
  const queries = {};
  const gates = {
    task: deferred(),
    assignees: deferred(),
    prefix: deferred(),
    exact: deferred(),
    recent: deferred(),
    contains: deferred(),
  };
  const prisma = {
    project: { findMany: async () => [{ id: 7, title: "Visible" }] },
    task: {
      findMany: async () => {
        starts.push("task");
        return gates.task.promise;
      },
    },
    assignees: {
      findMany: async (args) => {
        starts.push("assignees");
        queries.assignees = args;
        return gates.assignees.promise;
      },
    },
    user: {
      findMany: async (args) => {
        if (args.where.AND?.length > 2) return [];
        const filter = args.where.AND?.[1];
        if (filter?.id?.in) {
          starts.push("recent");
          queries.recent = args;
          return gates.recent.promise;
        }
        if (JSON.stringify(args.where).includes('"equals"')) {
          starts.push("exact");
          queries.exact = args;
          return gates.exact.promise;
        }
        if (filter?.NOT) {
          starts.push("contains");
          queries.contains = args;
          return gates.contains.promise;
        }
        starts.push("prefix");
        queries.prefix = args;
        return gates.prefix.promise;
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
  const pending = handler(
    { method: "GET", headers: {}, query: { operator: "from", value: "al", resolve: "Alice", boardId: "7" } },
    res,
  );

  await waitFor(() => starts, 4);
  assert.deepEqual([...starts].sort(), ["assignees", "exact", "prefix", "task"]);
  assert.deepEqual(queries.assignees.select, { userId: true });
  assert.deepEqual(queries.assignees.where.task.projectId.in, [7]);
  assert.equal(queries.assignees.take, 100);
  assert.equal(queries.prefix.take, 100);
  assert.deepEqual(queries.prefix.orderBy, [{ displayName: "asc" }, { email: "asc" }, { id: "asc" }]);
  assert.equal(queries.prefix.where.AND[1].OR[0].displayName.startsWith, "al");
  assert.deepEqual(queries.exact.select, { id: true, displayName: true, email: true });
  assert.deepEqual(queries.exact.orderBy, [{ displayName: "desc" }, { email: "desc" }]);
  assert.equal(queries.exact.take, 100);
  assert.equal(queries.exact.where.AND[1].OR[0].displayName.equals, "Alice");

  gates.task.resolve([{ userId: 5 }, { userId: 5 }, { userId: 9 }]);
  gates.assignees.resolve([{ userId: 9 }, { userId: 11 }]);
  gates.prefix.resolve([]);

  await waitFor(() => starts, 6);
  assert.ok(starts.includes("recent"));
  assert.ok(starts.includes("contains"));
  assert.deepEqual(queries.recent.where.AND[1].id.in, [5, 9, 11]);
  assert.equal(queries.recent.take, 200);
  assert.equal(queries.contains.take, 100);
  assert.ok(queries.contains.where.AND[1].NOT);

  gates.recent.resolve([
    { id: 5, displayName: "Alice", email: "alice@test", members: [], tasks: [], assignees: [] },
  ]);
  gates.contains.resolve([
    { id: 7, displayName: "Al", email: "al@test", members: [], tasks: [], assignees: [] },
  ]);
  gates.exact.resolve([{ id: 5, displayName: "Alice", email: "alice@test" }]);

  await pending;
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.resolved, "Alice");
  assert.deepEqual(result.body.candidates.map((item) => item.id).sort((a, b) => a - b), [5, 7]);
});

test("chat mention runs owner, agents, projects and tasks together on all and named branches", async () => {
  for (const param of ["all", "Board"]) {
    const starts = [];
    const calls = {};
    const ownerGate = deferred();
    const agentGate = deferred();
    const projectsGate = deferred();
    const tasksGate = deferred();
    const prisma = {
      project: {
        findMany: async (args) => {
          if (args.select?.id && !args.select?.title) return [{ id: 7 }];
          starts.push("projects");
          calls.projects = args;
          return projectsGate.promise;
        },
        findFirst: async (args) => {
          starts.push("owner");
          calls.owner = args;
          return ownerGate.promise;
        },
      },
      task: {
        findMany: async (args) => {
          starts.push("tasks");
          calls.tasks = args;
          return tasksGate.promise;
        },
      },
    };
    const handler = load("src/pages/api/ai/chat/mention.ts", {
      "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
      "@/lib/auth/agentScope": { withAgentScopeRequest: (_request, run) => run() },
      "@/utils/controllers/projects/getAllIncludes": {
        projectContentAccessWhere: () => ({ ownerId: 6 }),
      },
      "@/lib/errors/reportError": { reportError: async () => {} },
      "@/lib/configs/http-status.config": {
        httpStatusConfig: {
          statusCodes: {
            400: { userMessage: "bad" },
            405: { userMessage: "method" },
            500: { userMessage: "error" },
          },
        },
      },
      "@/lib/prisma": { default: prisma },
      "@/utils/controllers/agents/boardMembers": {
        getBoardAgentMembers: async (projectId, userId) => {
          starts.push("agents");
          calls.agents = [projectId, userId];
          return agentGate.promise;
        },
      },
      "@/utils/controllers/search/document": {
        turbopufferFetchMentionTasks: async (query, projectIds, projectId) => {
          starts.push("tasks");
          calls.tasks = [query, projectIds, projectId];
          return tasksGate.promise;
        },
      },
      "@/utils/helperFunctions/mentionSearch": {
        selectMentionAgents: (agents) => agents,
      },
      "@/app/api/ai/_lib/aiErrorReport": { reportAiRequestError: async () => {} },
    }).default;
    const { res, result } = response();
    const pending = handler(
      { method: "GET", headers: {}, query: { param, projectId: "7" } },
      res,
    );

    await waitFor(() => starts, 4);
    assert.deepEqual([...starts].sort(), ["agents", "owner", "projects", "tasks"]);
    assert.equal(calls.owner.relationLoadStrategy, "join");
    assert.deepEqual(calls.owner.select, {
      owner: { select: { id: true, displayName: true } },
      members: { select: { user: { select: { id: true, displayName: true } } } },
    });
    assert.deepEqual(calls.agents, [7, 6]);
    assert.deepEqual(
      calls.projects.select,
      param === "all"
        ? { id: true, title: true, uniqueIdentifier: true }
        : { id: true, title: true, uniqueIdentifier: true, status: true },
    );
    if (param === "all") {
      assert.deepEqual(calls.tasks.select, {
        id: true,
        title: true,
        uniqueIndex: true,
        projectId: true,
        ticketNumber: true,
        status: true,
      });
    }

    ownerGate.resolve({
      owner: { id: 1, displayName: "Board Owner" },
      members: [{ user: { id: 2, displayName: "Other Member" } }],
    });
    agentGate.resolve([
      { agent: { id: "agent-1", displayName: "Board Agent", photoURL: null } },
    ]);
    projectsGate.resolve([
      { id: 7, title: "Board", uniqueIdentifier: "b", status: "Normal" },
    ]);
    tasksGate.resolve(
      param === "all"
        ? [{ id: 9, title: "Task", uniqueIndex: 4, projectId: 7, ticketNumber: "HTPR-9", status: "Normal" }]
        : [{ id: 9, name: "Task", type: "task", index: 4, project_id: 7, ticketNumber: "HTPR-9", status: "Normal" }],
    );

    await pending;
    assert.equal(result.statusCode, 200);
    const types = result.body.map((item) => item.type);
    if (param === "all") {
      assert.deepEqual(types, [
        "projectHeading",
        "project",
        "taskHeading",
        "task",
        "agentHeading",
        "agent",
        "peopleHeading",
        "name",
        "name",
      ]);
    } else {
      assert.deepEqual(types, [
        "projectHeading",
        "taskHeading",
        "task",
        "project",
        "agentHeading",
        "agent",
        "peopleHeading",
        "name",
      ]);
      assert.deepEqual(result.body.filter((item) => item.type === "name").map((item) => item.id), [1]);
    }
  }
});

test("custom instruction GET overlaps haiku gate with joined instruction read", async () => {
  const starts = [];
  const calls = {};
  const haikuGate = deferred();
  const findGate = deferred();
  const handler = load("src/pages/api/ai/project/customInstruction.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/utils/helperFunctions/multiPages": { validateIntegerParam: () => 15 },
    "@/utils/controllers/projects/getAllIncludes": { getProjectWhere: () => ({ ownerId: 6 }) },
    "@/lib/aiModelOptions": {
      getAiModelOptionById: (id) => ({ id, source: "test" }),
      getAiDefaultModelOptionForPlan: () => ({}),
      defaultAiModelOption: {},
    },
    "@/app/api/ai/_lib/byokKeys": { getAiDefaultModelContext: async () => ({}) },
    "@/app/api/ai/_lib/planGate": {
      haiku55ModelEnabled: async () => {
        starts.push("haiku");
        return haikuGate.promise;
      },
    },
    "@/lib/errors/reportError": { reportError: async () => {} },
    "@/app/api/ai/_lib/aiErrorReport": { reportAiRequestError: async () => {} },
    "@/lib/prisma": {
      default: {
        aI_Custom_Instructions: {
          findFirst: async (args) => {
            starts.push("findFirst");
            calls.findFirst = args;
            return findGate.promise;
          },
        },
      },
    },
  }).default;
  const { res, result } = response();
  const pending = handler(
    { method: "GET", headers: {}, query: { projectId: "15" } },
    res,
  );

  await waitFor(() => starts, 2);
  assert.deepEqual([...starts].sort(), ["findFirst", "haiku"]);
  assert.equal(calls.findFirst.relationLoadStrategy, "join");
  assert.equal(calls.findFirst.where.projectId, 15);
  assert.deepEqual(calls.findFirst.include, { attachments: true });

  haikuGate.resolve(true);
  findGate.resolve({ id: 1, projectId: 15, model_selected: "model-a", attachments: [] });

  await pending;
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.model_selected, "model-a");
});

test("member and owner lookup joins with slim owner and member ids", async () => {
  const calls = [];
  const loaded = load("src/utils/controllers/getMemberAndOwnerForBoard.ts", {
    "@/lib/prisma": {
      default: {
        project: {
          findUnique: async (args) => {
            calls.push(args);
            if (args.where.id === 999) return null;
            return { ownerId: 6, members: [{ userId: 1 }, { userId: 2 }] };
          },
        },
      },
    },
  });
  const getMemberAndOwner = loaded.default;

  const result = await getMemberAndOwner(15);
  assert.deepEqual(result, [6, 1, 2]);
  assert.equal(calls[0].relationLoadStrategy, "join");
  assert.equal(Object.hasOwn(calls[0], "include"), false);
  assert.deepEqual(calls[0].select, {
    ownerId: true,
    members: { where: { agentId: null }, select: { userId: true } },
  });
  assert.equal(await getMemberAndOwner(999), "something went wrong");
});

test("team members list joins member rows without changing team or user reads", async () => {
  const calls = { team: [], memberTeam: [], user: [] };
  const loaded = load("src/pages/api/members/getAllTeamMembers.ts", {
    "@/lib/auth/getSessionUser": { getSessionUser: async () => ({ userId: 6 }) },
    "@/lib/auth/desktopCliTokenUser": { logDesktopCliResponse: () => {} },
    "@/utils/controllers/teams/hasTeamMembershipAccess": {
      hasTeamMembershipAccess: async () => true,
    },
    "@/lib/prisma": {
      default: {
        team: {
          findUnique: async (args) => {
            calls.team.push(args);
            return { googleAccount: { userId: 1 } };
          },
        },
        member_Team: {
          findMany: async (args) => {
            calls.memberTeam.push(args);
            return [{ user: { id: 2, displayName: "Member" } }];
          },
        },
        user: {
          findUnique: async (args) => {
            calls.user.push(args);
            return { id: 1, displayName: "Owner" };
          },
        },
      },
    },
  });
  const { res, result } = response();
  await loaded.default(
    { method: "GET", headers: {}, query: { teamId: "team-1" } },
    res,
  );

  assert.equal(result.statusCode, 200);
  assert.equal(calls.memberTeam.length, 1);
  assert.equal(calls.memberTeam[0].relationLoadStrategy, "join");
  assert.equal(Object.hasOwn(calls.team[0], "relationLoadStrategy"), false);
  assert.equal(Object.hasOwn(calls.user[0], "relationLoadStrategy"), false);
});
