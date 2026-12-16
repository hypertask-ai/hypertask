const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("getAll overlaps board subtask defaults with project reads and uses joined loading", async () => {
  const calls = [];
  const shows = createDeferred();
  let showsStarted = false;
  let showsStartedWhenProjectsResolved = false;
  const prisma = {
    user: {
      findUnique: async (args) => {
        calls.push(["user", args]);
        return { id: 6 };
      },
    },
    project: {
      findMany: async (args) => {
        calls.push(["projects", args]);
        await new Promise((resolve) => setImmediate(resolve));
        showsStartedWhenProjectsResolved = showsStarted;
        shows.resolve(false);
        return [{ id: 15, title: "Hypertask Product" }];
      },
    },
  };
  const getAllProjects = loadModule("src/utils/controllers/projects/getAll.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "./getAllIncludes": {
      getProjectIncludeWithoutTasks: () => ({ members: true }),
      getProjectWhere: (userId) => ({ OR: [{ ownerId: userId }] }),
      projectBootstrapSelect: { id: true, title: true },
    },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {
      sanitizeProjectBoardFilters: (project) => project,
    },
    "@/lib/savedViews/boardDefaultSubtasks": {
      boardDefaultShowsSubtasks: () => {
        showsStarted = true;
        calls.push(["shows", {}]);
        return shows.promise;
      },
    },
  }).default;

  const result = await getAllProjects(6, 6);

  assert.equal(showsStartedWhenProjectsResolved, true);
  assert.deepEqual(calls.find(([name]) => name === "user")[1], {
    where: { id: 6 },
    select: { id: true },
  });
  assert.equal(calls.find(([name]) => name === "projects")[1].relationLoadStrategy, "join");
  assert.equal(result.status, 200);
});

test("getFirst uses joined loading, slim user select, and overlaps subtask defaults", async () => {
  const calls = [];
  const shows = createDeferred();
  let showsStarted = false;
  let showsStartedWhenPrimaryResolved = false;
  let findFirstCount = 0;
  const prisma = {
    user: {
      findUnique: async (args) => {
        calls.push(["user", args]);
        return { id: 6 };
      },
    },
    project: {
      findFirst: async (args) => {
        calls.push(["project", args]);
        if (findFirstCount === 0) {
          findFirstCount += 1;
          await new Promise((resolve) => setImmediate(resolve));
          showsStartedWhenPrimaryResolved = showsStarted;
          shows.resolve(false);
          return null;
        }
        return { id: 15, title: "Hypertask Product" };
      },
    },
  };
  const getFirst = loadModule("src/utils/controllers/projects/getFirst.ts", {
    "@/lib/prisma": { __esModule: true, default: prisma },
    "@/utils/helperFunctions/Views/BoardFilterSanitizer": {
      sanitizeProjectBoardFilters: (project) => project,
    },
    "@/lib/savedViews/boardDefaultSubtasks": {
      boardDefaultShowsSubtasks: () => {
        showsStarted = true;
        calls.push(["shows", {}]);
        return shows.promise;
      },
    },
    "@/utils/controllers/projects/getAllIncludes": {
      getProjectWhere: (userId) => ({ OR: [{ ownerId: userId }] }),
    },
    "./getAll": {
      getProjectViewInclude: () => ({}),
    },
  }).default;

  const result = await getFirst(6);

  assert.equal(showsStartedWhenPrimaryResolved, true);
  assert.deepEqual(calls.find(([name]) => name === "user")[1], {
    where: { id: 6 },
    select: { id: true },
  });
  const projectCalls = calls.filter(([name]) => name === "project");
  assert.equal(projectCalls.length, 2);
  assert.equal(projectCalls[0][1].relationLoadStrategy, "join");
  assert.equal(projectCalls[1][1].relationLoadStrategy, "join");
  assert.equal(result.status, 200);
  assert.equal(result.json.id, 15);
});

test("getProjectMembers overlaps board agents with the project read and uses joined loading", async () => {
  const calls = [];
  const agents = createDeferred();
  let agentsStarted = false;
  let agentsStartedWhenProjectResolved = false;
  const prisma = {
    project: {
      findFirst: async (args) => {
        calls.push(["project", args]);
        await new Promise((resolve) => setImmediate(resolve));
        agentsStartedWhenProjectResolved = agentsStarted;
        agents.resolve([
          {
            agent: { id: "agent-1", displayName: "Helper" },
            user: { id: 7, displayName: "Owner", email: "owner@example.com" },
          },
        ]);
        return {
          owner: { id: 6, displayName: "Owner", email: "owner@example.com" },
          members: [],
        };
      },
    },
  };
  const { getProjectMembers } = loadModule(
    "src/utils/controllers/projects/getProjectMembers.ts",
    {
      "@/lib/prisma": { __esModule: true, default: prisma },
      "@/utils/controllers/agents/boardMembers": {
        getBoardAgentMembers: () => {
          agentsStarted = true;
          calls.push(["agents", {}]);
          return agents.promise;
        },
      },
    },
  );

  const result = await getProjectMembers(15, undefined, 6);

  assert.equal(agentsStartedWhenProjectResolved, true);
  assert.equal(calls.find(([name]) => name === "project")[1].relationLoadStrategy, "join");
  assert.equal(result.error, null);
  assert.equal(result.members.length, 2);
  assert.equal(result.members[1].id, "agent-1");
});

test("getProjectMembers returns 404 when the project is missing", async () => {
  const prisma = {
    project: {
      findFirst: async () => null,
    },
  };
  const { getProjectMembers } = loadModule(
    "src/utils/controllers/projects/getProjectMembers.ts",
    {
      "@/lib/prisma": { __esModule: true, default: prisma },
      "@/utils/controllers/agents/boardMembers": {
        getBoardAgentMembers: async () => {
          throw new Error("board agents must not be awaited when project is missing");
        },
      },
    },
  );

  const result = await getProjectMembers(999, undefined, 6);

  assert.deepEqual(result, {
    members: null,
    error: { status: 404, message: "Project with ID 999 not found" },
  });
});
