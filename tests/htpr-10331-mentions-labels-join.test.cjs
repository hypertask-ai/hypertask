const assert = require("node:assert/strict");
const test = require("node:test");
const { loadModule } = require("./helpers/loadModule.cjs");
const { stubFlags } = require("./helpers/flags.cjs");

const projectAccessWhere = (userId) => ({
  OR: [
    { ownerId: userId },
    { members: { some: { userId, agentId: null } } },
  ],
});

function loadTaskSearch(prisma, options = {}) {
  const loaded = loadModule("src/utils/controllers/tasks/taskSearchByParam.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/aiModelOptions": {
      aiModelDefinitions: [],
      aiImageModelDefinitions: [],
    },
    "@/utils/controllers/projects/getAllIncludes": {
      projectContentAccessWhere: projectAccessWhere,
    },
    "@/utils/controllers/agents/boardMembers": {
      getBoardAgentMembers: async () => [],
    },
    "../search/document": {
      turbopufferFetchMentionTasks: async () => options.mentionTasks ?? [],
    },
    "@/lib/flags": stubFlags({}),
  });
  return loaded.default ?? loaded;
}

function createTaskSearchPrisma(calls) {
  return {
    project: {
      findMany: async (args) => {
        calls.projectFindMany.push(args);
        if (args.select?.id && !args.select?.title) {
          return [{ id: 7 }];
        }
        return [{ id: 9, title: "Test Board", uniqueIdentifier: "tb" }];
      },
      findFirst: async (args) => {
        calls.projectFindFirst.push(args);
        return {
          owner: { id: 1, displayName: "Owner" },
          members: [{ user: { id: 2, displayName: "Member" } }],
        };
      },
    },
    user: {
      findFirst: async (args) => {
        calls.userFindFirst.push(args);
        return { id: 332 };
      },
    },
    task: {
      findMany: async (args) => {
        calls.taskFindMany.push(args);
        return [
          {
            id: 100,
            title: "A task",
            uniqueIndex: 3,
            projectId: 7,
            ticketNumber: "HTPR-100",
          },
        ];
      },
    },
    page: {
      findMany: async () => [],
    },
  };
}

function createTaskSearchCalls() {
  return {
    projectFindMany: [],
    projectFindFirst: [],
    userFindFirst: [],
    taskFindMany: [],
  };
}

const expectedOwnerSelect = {
  owner: { select: { id: true, displayName: true } },
  members: {
    where: { agentId: null },
    select: { user: { select: { id: true, displayName: true } } },
  },
};

test("taskSearchByParam all uses joined owner loading and slim project, task, and user selects", async () => {
  const calls = createTaskSearchCalls();
  const taskSearchByParam = loadTaskSearch(createTaskSearchPrisma(calls));

  const result = await taskSearchByParam("all", 42, 7);

  assert.equal(result.status, 200);
  const ownerQuery = calls.projectFindFirst[0];
  assert.equal(ownerQuery.relationLoadStrategy, "join");
  assert.deepEqual(ownerQuery.select, expectedOwnerSelect);
  assert.deepEqual(calls.userFindFirst[0].select, { id: true });

  const searchProjects = calls.projectFindMany.find((args) => args.select?.title);
  assert.ok(searchProjects);
  assert.deepEqual(searchProjects.select, {
    id: true,
    title: true,
    uniqueIdentifier: true,
  });

  assert.equal(calls.taskFindMany.length, 1);
  assert.deepEqual(calls.taskFindMany[0].select, {
    id: true,
    title: true,
    uniqueIndex: true,
    projectId: true,
    ticketNumber: true,
  });

  assert.deepEqual(
    result.json.filter((item) => item.type === "task"),
    [
      {
        id: 100,
        name: "A task",
        type: "task",
        index: 3,
        project_id: 7,
        ticketNumber: "HTPR-100",
      },
    ],
  );
});

test("taskSearchByParam search uses joined owner loading and slim project and user selects", async () => {
  const calls = createTaskSearchCalls();
  const taskSearchByParam = loadTaskSearch(createTaskSearchPrisma(calls));

  const result = await taskSearchByParam("test", 42, 7);

  assert.equal(result.status, 200);
  const ownerQuery = calls.projectFindFirst[0];
  assert.equal(ownerQuery.relationLoadStrategy, "join");
  assert.deepEqual(ownerQuery.select, expectedOwnerSelect);
  assert.deepEqual(calls.userFindFirst[0].select, { id: true });

  const searchProjects = calls.projectFindMany.find((args) => args.select?.title);
  assert.ok(searchProjects);
  assert.deepEqual(searchProjects.select, {
    id: true,
    title: true,
    uniqueIdentifier: true,
  });
  assert.equal(calls.taskFindMany.length, 0);

  assert.deepEqual(
    result.json.filter((item) => item.type === "project"),
    [
      {
        id: 9,
        name: "Test Board",
        type: "project",
        identifier: "TB",
      },
    ],
  );
});

test("labels getByProject computes counts from task rows and keeps the 200 label payload", async () => {
  const calls = { labelFindMany: [] };
  const prisma = {
    project: {
      findFirst: async () => ({ id: 7 }),
    },
    label: {
      findMany: async (args) => {
        calls.labelFindMany.push(args);
        return [
          {
            id: 1,
            name: "Bug",
            task: [
              { task: { id: 11, status: "Normal" } },
              { task: { id: 12, status: "Archive" } },
              { task: { id: 13, status: "Normal" } },
            ],
            _count: { task: 99 },
          },
        ];
      },
    },
  };
  const loaded = loadModule("src/pages/api/labels/getByProject.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/auth/getSessionUser": {
      getSessionUser: async () => ({ userId: 42 }),
    },
    "@/lib/auth/agentScope": {
      withAgentScopeRequest: (_req, run) => run(),
    },
    "@/utils/controllers/projects/getAllIncludes": {
      projectContentAccessWhere: (userId) => ({ OR: [{ ownerId: userId }] }),
    },
  });
  const handler = loaded.default ?? loaded;
  const res = {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    },
  };

  await handler(
    { method: "GET", query: { projectId: "7" }, headers: {} },
    res,
  );

  assert.equal(res.statusCode, 200);
  const labelQuery = calls.labelFindMany[0];
  assert.equal(labelQuery.relationLoadStrategy, undefined);
  assert.equal(labelQuery.include._count, undefined);
  assert.deepEqual(labelQuery.orderBy, { value: "asc" });
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0]._count.task, 2);
  assert.equal(res.body[0]._count.archived, 1);
});
